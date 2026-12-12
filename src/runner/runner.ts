import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { ConfigService } from '../config/service';
import type { EventBus } from '../events/bus';
import { Knowledge } from '../knowledge/knowledge';
import type { Router } from '../llm/router';
import { handoffOf, spanOf } from '../observability/spanOf';
import { toJsonl } from '../observability/tree';
import type { Tracer } from '../observability/tracer';
import { ConventionsSchema, PlanSchema, ReportSchema, SpecSchema, type Conventions, type DeployResult, type Plan, type Report, type Ticket } from '../schemas';
import type { ArtifactStore } from '../store/artifacts';
import type { RunRow, Store } from '../store/store';
import { cloneOnto, cloneRepo, createBranch, headSha, resetTo } from '../tools/git';
import { addWorktree, integrateSquash, removeWorktree } from '../tools/worktree';
import { Mutex } from '../util/mutex';
import { registerSecret, scrub } from '../util/scrub';
import { isSecretKey } from '../work/envFile';
import { runChange } from '../stages/change';
import type { StageContext } from '../stages/context';
import { runDeploy } from '../stages/deploy';
import { runDiscover } from '../stages/discover';
import { makeTicket } from '../stages/feedback';
import { runPlan } from '../stages/plan';
import { pickBatch } from '../stages/parallel';
import { emitPhase, stationOf } from '../board/events';
import { publishRun } from '../stages/publish';
import { runBrowserCheck } from '../stages/browserCheck';
import { runFreshClone } from '../stages/freshClone';
import { exportTrail } from '../trail/export';
import type { BlobStore } from '../observability/blobs';
import { runReview } from '../stages/review';
import { nextReviewFixRound, planReviewFixes } from '../stages/reviewFix';
import { runSpec } from '../stages/spec';
import { executeTask, type TaskOutcome } from '../stages/taskLoop';
import { runVerify } from '../stages/verify';
import { resolveCompleted, type Escalations } from './escalation';

export interface RunnerDeps {
  config: ConfigService; store: Store; artifacts: ArtifactStore; bus: EventBus; router: Router;
  escalations: Escalations; stateDir: string; packsDir: string; tracer?: Tracer; blobs?: BlobStore;
}

const BaselineSchema = z.object({ baseSha: z.string() });
const RepomapSchema = z.object({ map: z.string() });

export class Runner {
  private active = new Set<string>();
  private pending = new Map<string, { text: string; itemId?: string }[]>(); // changes that arrived while the run was executing
  private settled: ((runId: string) => void)[] = [];
  constructor(private d: RunnerDeps) {}

  recover(): void { this.d.store.markInterrupted(); }

  async createRun(input: { repo: string; requirement: string; projectId?: string; itemId?: string; base?: { workdir: string; branch: string } }): Promise<string> {
    const id0 = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`; // random tail: two runs in one millisecond must not share a workdir
    const workdir = join(this.d.stateDir, 'work', id0);
    mkdirSync(join(this.d.stateDir, 'work'), { recursive: true });
    const branch = `factory/${id0}`;
    if (input.base) await cloneOnto(input.base.workdir, workdir, input.base.branch, branch, input.repo);
    else { await cloneRepo(input.repo, workdir); await createBranch(workdir, branch); }
    const run = this.d.store.createRun({ repo: input.repo, requirement: input.requirement, workdir, branch, projectId: input.projectId, itemId: input.itemId });
    this.d.artifacts.write(run.id, 'baseline.json', { baseSha: await headSha(workdir) });
    this.d.bus.emit(run.id, 'run.created', { repo: input.repo, branch, itemId: input.itemId });
    return run.id;
  }

  /** Called after every execute() finishes, whether the run completed or threw. The scheduler uses it to start the next ticket. */
  onSettled(cb: (runId: string) => void): void { this.settled.push(cb); }
  isActive(runId: string): boolean { return this.active.has(runId); }

  private ctx(run: RunRow): StageContext {
    const env = run.projectId ? this.d.store.getProjectEnv(run.projectId) : undefined;
    for (const [k, v] of Object.entries(env ?? {})) if (isSecretKey(k)) registerSecret(v); // redact even if the env was stored by a path that did not register it
    return { runId: run.id, workdir: run.workdir, requirement: run.requirement, env, llm: this.d.router.for(run.id), artifacts: this.d.artifacts, bus: this.d.bus, store: this.d.store, config: this.d.config, knowledge: new Knowledge(run.workdir, this.d.packsDir), tracer: this.d.tracer };
  }

  private setStage(runId: string, stage: string) { this.d.store.updateRun(runId, { stage }); this.d.bus.emit(runId, 'station.changed', { station: stationOf(stage) }); }

  async execute(runId: string): Promise<RunRow> {
    if (this.active.has(runId)) throw new Error(`Run ${runId} is already executing`);
    this.active.add(runId);
    try {
      let row: RunRow;
      do { row = await this.runPass(runId); } while ((this.pending.get(runId)?.length ?? 0) > 0); // a change that arrived during review/deploy gets another pass
      return row;
    } finally {
      this.active.delete(runId);
      for (const cb of this.settled) { try { cb(runId); } catch { /* a listener never breaks a run */ } }
    }
  }

  private async runPass(runId: string): Promise<RunRow> {
    const started = Date.now();
    try {
      const run = this.d.store.getRun(runId)!;
      this.d.store.updateRun(runId, { status: 'running' });
      const ctx = this.ctx(run); const a = this.d.artifacts;
      const { baseSha } = a.read(runId, 'baseline.json', BaselineSchema);

      let conventions: Conventions, repomap: string;
      if (a.has(runId, 'conventions.json')) {
        conventions = a.read(runId, 'conventions.json', ConventionsSchema);
        repomap = a.read(runId, 'repomap.json', RepomapSchema).map;
      } else { this.setStage(runId, 'discover'); ({ conventions, repomap } = await spanOf(ctx, 'stage', 'discover', {}, () => runDiscover(ctx))); }

      let spec = a.readOptional(runId, 'spec.json', SpecSchema);
      if (!spec) { this.setStage(runId, 'spec'); spec = await spanOf(ctx, 'stage', 'spec', {}, () => runSpec(ctx, conventions, repomap)); }
      let plan = a.readOptional(runId, 'plan.json', PlanSchema);
      if (!plan) { this.setStage(runId, 'plan'); plan = await spanOf(ctx, 'stage', 'plan', {}, () => runPlan(ctx, spec!, conventions, repomap)); }

      this.setStage(runId, 'build');
      plan = await spanOf(ctx, 'stage', 'build', {}, () => this.runTasks(ctx, plan!, conventions, repomap));

      const limits = this.d.config.get().limits;
      for (let round = 0; round < limits.maxFeedbackRounds; round++) {
        const failed = plan.tasks.filter((t) => t.status === 'failed');
        if (!failed.length) break;
        this.setStage(runId, 'feedback');
        const fixes = failed.map((t) => ({ id: `${t.id}-fix${round + 1}`, title: `Fix: ${t.title}`, description: `Previous attempt failed: ${t.note ?? 'unknown reason'}. Re-implement the task so verification passes. Original task: ${t.description}`, files: t.files, dependsOn: [], test: t.test, acceptance: t.acceptance, status: 'pending' as const }));
        if (plan.tasks.some((t) => fixes.some((f) => f.id === t.id))) break;
        plan = { tasks: [...plan.tasks, ...fixes] }; a.write(runId, 'plan.json', plan);
        plan = await spanOf(ctx, 'stage', 'feedback', { round: round + 1 }, () => this.runTasks(ctx, plan!, conventions, repomap));
      }

      this.setStage(runId, 'verify');
      let finalVerify = await spanOf(ctx, 'stage', 'verify', {}, () => runVerify(ctx, 'final', conventions));
      this.setStage(runId, 'review');
      let review = await spanOf(ctx, 'stage', 'review', {}, () => runReview(ctx, conventions, baseSha));
      // Fix what the reviewers found, then check again. Bounded: a finding the fix does not resolve becomes a ticket below.
      for (let round = nextReviewFixRound(plan); round <= limits.maxReviewFixRounds; round++) {
        const fix = await spanOf(ctx, 'stage', 'reviewfix', { round }, () => planReviewFixes(ctx, review, plan!, round));
        if (!fix.tasks.length) break; // nothing actionable: no extra verify or review
        this.setStage(runId, 'feedback');
        plan = { tasks: [...plan.tasks, ...fix.tasks] }; a.write(runId, 'plan.json', plan);
        plan = await spanOf(ctx, 'stage', 'reviewfix-build', { round }, () => this.runTasks(ctx, plan!, conventions, repomap));
        this.setStage(runId, 'verify');
        finalVerify = await spanOf(ctx, 'stage', 'verify', { round }, () => runVerify(ctx, 'final', conventions));
        this.setStage(runId, 'review');
        review = await spanOf(ctx, 'stage', 'review', { round }, () => runReview(ctx, conventions, baseSha));
      }
      let deploy: DeployResult;
      const hasEnv = Object.keys(ctx.env ?? {}).length > 0; // a person who gave the project an environment wants it used
      if (this.d.config.get().deploy.enabled || hasEnv) { this.setStage(runId, 'deploy'); deploy = await spanOf(ctx, 'stage', 'deploy', {}, () => runDeploy(ctx, conventions)); }
      else {
        deploy = { ok: true, verified: false, detail: 'Deploy smoke test is off (deploy.enabled is false)' };
        a.write(runId, 'deploy.json', deploy);
        this.d.bus.emit(runId, 'deploy.skipped', { reason: deploy.detail });
      }

      let browserNote: string | undefined; let browserFailed: string | undefined;
      if (this.d.config.get().deploy.enabled || hasEnv) { // the browser check shares deploy's decision: it needs the app's environment
        const b = await spanOf(ctx, 'stage', 'browser', {}, () => runBrowserCheck(ctx, conventions));
        if (!b.ok) browserFailed = b.detail; else if (!b.verified) browserNote = `browser: ${b.detail}`;
      }

      const tickets: Ticket[] = [];
      if (browserFailed) tickets.push(makeTicket(ctx, { source: 'deploy', title: 'Browser check failed', description: browserFailed }));
      for (const t of plan.tasks.filter((x) => x.status === 'failed' || x.status === 'parked')) {
        if (!plan.tasks.some((f) => f.id === `${t.id}-fix1` && f.status === 'done')) tickets.push(makeTicket(ctx, { source: 'task', title: `Task ${t.id} not completed: ${t.title}`, description: t.note ?? 'Task failed or was parked' }));
      }
      if (!finalVerify.passed) tickets.push(makeTicket(ctx, { source: 'verify', title: 'Final verification failed', description: finalVerify.steps.filter((s) => !s.ok).map((s) => `${s.name}: ${s.output}`).join('\n') }));
      if (!finalVerify.verified) tickets.push(makeTicket(ctx, { source: 'verify', title: 'Nothing could be verified by tests', description: finalVerify.notVerified.join('; ') || 'No test command ran, so the result is not verified.' }));
      for (const g of review.gates.filter((x) => !x.passed && x.blocking)) tickets.push(makeTicket(ctx, { source: 'review', title: `Gate failed: ${g.name}`, description: g.detail }));
      for (const f of review.findings.filter((x) => x.severity === 'blocker')) tickets.push(makeTicket(ctx, { source: 'review', title: `${f.kind} blocker`, description: `${f.file ?? ''} ${f.message}` }));
      if (!deploy.ok) tickets.push(makeTicket(ctx, { source: 'deploy', title: 'Deploy smoke test failed', description: deploy.detail }));

      resolveCompleted(this.d.store, runId, plan.tasks.filter((t) => t.status === 'done').map((t) => t.id)); // notes for tasks that later finished
      const done = plan.tasks.filter((t) => t.status === 'done').length;
      let status = done === 0 ? 'blocked' : tickets.length ? 'completed_with_issues' : 'completed';
      let publish: Report['publish'];
      if (this.d.config.get().publish.enabled) {
        this.d.bus.emit(runId, 'station.changed', { station: 'publish' });
        await this.exportTrailInto(runId, status, tickets, ctx);
        if (status === 'completed' && this.d.config.get().verification.freshClone) { // the last check before main moves: does it work for a stranger?
          const fc = await runFreshClone(ctx, conventions);
          if (!fc.ok) { tickets.push(makeTicket(ctx, { source: 'verify', title: 'Fresh-clone check failed', description: `${fc.detail}\n${fc.steps.filter((x) => !x.ok).map((x) => `${x.name}: ${x.output}`).join('\n')}` })); status = 'completed_with_issues'; }
        }
        const p = await spanOf(ctx, 'stage', 'publish', {}, () => publishRun(ctx, { status, tasks: plan.tasks.filter((t) => t.status === 'done') }, async () => (await runVerify(ctx, 'final', conventions)).passed));
        for (const pr of p.problems) tickets.push(makeTicket(ctx, { source: 'deploy', title: pr.title, description: pr.description }));
        publish = { branch: p.branch, trunkCommit: p.trunkCommit, tag: p.tag, skipped: p.skipped, pr: p.pr };
      }
      const report = this.report(runId, plan, [...finalVerify.notVerified, ...(deploy.verified ? [] : [deploy.detail]), ...(browserNote ? [browserNote] : []), ...review.gates.filter((g) => !g.verified).map((g) => `${g.name}: ${g.detail}`)], tickets.length, status, started, publish);
      a.write(runId, 'report.json', report);
      this.d.store.updateRun(runId, { status, stage: 'finished' });
      this.d.bus.emit(runId, 'station.changed', { station: 'done' });
      this.d.bus.emit(runId, 'run.completed', { status, report });
      this.exportTrace(runId);
      return this.d.store.getRun(runId)!;
    } catch (e) {
      this.d.store.updateRun(runId, { status: 'failed' });
      this.d.bus.emit(runId, 'run.failed', { error: (e as Error).message });
      this.exportTrace(runId);
      throw e;
    }
  }

  /** Commit factory-logs/, FACTORY.md and the README block before publishing. A failure becomes a ticket and never stops the run. */
  private async exportTrailInto(runId: string, status: string, tickets: Ticket[], ctx: StageContext): Promise<void> {
    if (!this.d.blobs) return;
    try {
      const row = this.d.store.getRun(runId)!;
      const r = await exportTrail({ store: this.d.store, artifacts: this.d.artifacts, blobs: this.d.blobs, config: this.d.config }, { ...row, status });
      if (r.commit) this.d.bus.emit(runId, 'trail.exported', { commit: r.commit });
    } catch (e) {
      this.d.bus.emit(runId, 'trail.skipped', { error: scrub((e as Error).message) });
      tickets.push(makeTicket(ctx, { source: 'deploy', title: 'Factory trail was not exported', description: scrub((e as Error).message) }));
    }
  }

  /** Write the run's spans and handoffs as trace.jsonl (one JSON object per line). Never fails a run. */
  private exportTrace(runId: string): void {
    try {
      const text = toJsonl(this.d.store.listEvents(runId, 0, 1_000_000));
      if (text) writeFileSync(join(this.d.artifacts.dir(runId), 'trace.jsonl'), text);
    } catch { /* tracing never breaks a run */ }
  }

  private async runTasks(ctx: StageContext, plan: Plan, conventions: Conventions, repomap: string): Promise<Plan> {
    const a = this.d.artifacts; const save = () => a.write(ctx.runId, 'plan.json', plan);
    const name = basename(ctx.workdir);
    const wtDir = (id: string) => join(this.d.stateDir, 'work', `${name}-wt`, id);
    const wtBranch = (id: string) => `factory-task/${name}/${id}`;
    for (const t of plan.tasks) if (t.status === 'running') { // resume after a crash: discard the interrupted attempt entirely
      if (t.baseSha) await resetTo(ctx.workdir, t.baseSha);
      await removeWorktree(ctx.workdir, wtDir(t.id), wtBranch(t.id)); // and its worktree, if it had one
      t.status = 'pending';
    }
    const serialOnly = new Set<string>(); const mutex = new Mutex();
    for (;;) {
      plan = await this.drainPending(ctx, plan, conventions, repomap); // absorb change requests between batches
      const batch = pickBatch(plan, this.d.config.get().limits.maxParallelTasks, serialOnly);
      if (!batch.length) break;
      const base = await headSha(ctx.workdir);
      for (const t of batch) {
        t.baseSha = base; t.status = 'running';
        this.d.bus.emit(ctx.runId, 'task.started', { taskId: t.id, title: t.title });
      }
      save();
      await Promise.all(batch.map(async (t) => {
        if (batch.length === 1) { // the original serial path, unchanged
          const out = await spanOf(ctx, 'task', t.id, { title: t.title }, async (h) => { const o = await executeTask(ctx, t, conventions, repomap); h.set({ status: o.status, attempts: o.attempts }); return o; });
          if (out.status === 'failed') await resetTo(ctx.workdir, base); // a failed task must not leave broken code or tests behind
          await this.finishTask(ctx, t, out, save);
          return;
        }
        const dir = wtDir(t.id); const branch = wtBranch(t.id);
        try {
          await removeWorktree(ctx.workdir, dir, branch); // leftovers from an earlier crash
          await addWorktree(ctx.workdir, dir, branch, base);
          const out = await spanOf(ctx, 'task', t.id, { title: t.title, parallel: true }, async (h) => { const o = await executeTask({ ...ctx, workdir: dir }, t, conventions, repomap); h.set({ status: o.status, attempts: o.attempts }); return o; });
          if (out.status === 'failed') { await mutex.run(() => this.finishTask(ctx, t, out, save)); return; }
          await mutex.run(async () => {
            const before = await headSha(ctx.workdir);
            const m = await spanOf(ctx, 'merge', t.id, {}, async (h) => { const r = await integrateSquash(ctx.workdir, branch, `feat(factory): ${t.title} [${t.id}]`); h.set({ result: r.ok ? 'merged' : 'conflict' }); if (!r.ok) handoffOf(ctx, { from: 'merge', to: 'planner', kind: 'conflict', summary: `${t.id}: ${r.reason}`, taskId: t.id, content: r.reason }); return r; });
            if (!m.ok) return this.requeue(ctx, t, serialOnly, `could not merge in parallel (${m.reason})`, save);
            if (m.commit && !(await runVerify(ctx, `${t.id}-merged`, conventions)).passed) { // fine alone, broken together
              await resetTo(ctx.workdir, before);
              return this.requeue(ctx, t, serialOnly, 'passed alone but failed verification once merged', save);
            }
            if (m.commit) this.d.bus.emit(ctx.runId, 'task.merged', { taskId: t.id, commit: m.commit });
            await this.finishTask(ctx, t, { ...out, commit: m.commit ?? undefined }, save);
          });
        } finally { await removeWorktree(ctx.workdir, dir, branch); }
      }));
    }
    for (const t of plan.tasks) if (t.status === 'pending') { t.status = 'parked'; t.note = 'dependency failed or was not completed'; }
    save();
    return plan;
  }

  /** Put a task back so it runs alone, on top of everything already merged. */
  private requeue(ctx: StageContext, t: Plan['tasks'][number], serialOnly: Set<string>, reason: string, save: () => void): void {
    serialOnly.add(t.id); t.status = 'pending'; t.note = undefined; save();
    this.d.bus.emit(ctx.runId, 'task.requeued', { taskId: t.id, reason });
  }

  /** Record a task's outcome: the plan, the board events, the escalation on failure, and the mid-run publish. */
  private async finishTask(ctx: StageContext, t: Plan['tasks'][number], out: TaskOutcome, save: () => void): Promise<void> {
    t.status = out.status; t.commit = out.status === 'done' ? out.commit : undefined; t.note = out.reason; save();
    if (out.status === 'done') {
      resolveCompleted(this.d.store, ctx.runId, [t.id]);
      emitPhase(this.d.bus, ctx.runId, t.id, 'done', out.attempts, 'builder');
      this.d.bus.emit(ctx.runId, 'task.done', { taskId: t.id, commit: out.commit, attempts: out.attempts, tests: out.verify?.tests });
      if (this.d.config.get().publish.enabled) await publishRun(ctx, { status: 'in_progress', tasks: [] }, async () => true); // push the work branch as we go; never blocks the run
    } else {
      emitPhase(this.d.bus, ctx.runId, t.id, 'failed', out.attempts, 'builder');
      this.d.bus.emit(ctx.runId, 'task.failed', { taskId: t.id, reason: out.reason, attempts: out.attempts });
      this.d.escalations.raise(ctx.runId, { taskId: t.id, kind: 'task_failure', reason: out.reason ?? 'task failed' });
    }
  }

  private async drainPending(ctx: StageContext, plan: Plan, conventions: Conventions, repomap: string): Promise<Plan> {
    const queue = this.pending.get(ctx.runId);
    if (!queue?.length) return plan;
    this.pending.set(ctx.runId, []);
    let current = plan;
    for (const { text, itemId } of queue) {
      const spec = this.d.artifacts.read(ctx.runId, 'spec.json', SpecSchema);
      try {
        current = (await runChange(ctx, text, spec, current, conventions, repomap)).plan; // writes spec.json and plan.json
        if (itemId) this.d.store.updateItem(itemId, { status: 'applied' });
        this.d.bus.emit(ctx.runId, 'change.applied', { text: text.slice(0, 200), itemId });
      } catch (e) {
        const msg = scrub((e as Error).message);
        if (itemId) this.d.store.updateItem(itemId, { status: 'failed', note: msg.slice(0, 300) });
        this.d.bus.emit(ctx.runId, 'change.failed', { text: text.slice(0, 200), itemId, error: msg });
        makeTicket(ctx, { source: 'task', title: 'Change request could not be applied', description: `${text.slice(0, 200)} :: ${msg}` });
      }
    }
    return current;
  }

  private report(runId: string, plan: Plan, notVerified: string[], tickets: number, status: string, started: number, publish?: Report['publish']): Report {
    const store = this.d.store; const m = store.meterTotals(runId);
    let passed = 0, failed = 0;
    for (const t of plan.tasks) {
      try {
        const v = JSON.parse(readFileSync(join(this.d.artifacts.dir(runId), `verify/${t.id}.json`), 'utf8'));
        passed += v.tests.passed; failed += v.tests.failed;
      } catch { /* no verify artifact for this task */ }
    }
    return ReportSchema.parse({
      runId, status, tasksDone: plan.tasks.filter((t) => t.status === 'done').length, tasksTotal: plan.tasks.length,
      commits: plan.tasks.map((t) => t.commit).filter(Boolean), tests: { passed, failed },
      tokens: { input: m.inputTokens, output: m.outputTokens, calls: m.calls }, humanInputs: store.countHumanInputs(runId),
      assumptions: store.listAssumptions(runId).length, escalations: store.listEscalations(runId).length,
      notVerified, tickets, elapsedSec: Math.round((Date.now() - started) / 1000), publish,
    });
  }

  async requestChange(runId: string, text: string, itemId?: string): Promise<void> {
    const run = this.d.store.getRun(runId); if (!run) throw new Error(`Unknown run ${runId}`);
    this.d.store.addHumanInput(runId, 'change_request', text.slice(0, 200));
    this.d.bus.emit(runId, 'human_input', { kind: 'change_request', text: text.slice(0, 200) });
    this.pending.set(runId, [...(this.pending.get(runId) ?? []), { text, itemId }]);
    if (this.active.has(runId)) { // the run is executing: the runner absorbs it between tasks
      this.d.bus.emit(runId, 'change.queued', { text: text.slice(0, 200), itemId });
      return;
    }
    await this.execute(runId); // idle run: execute absorbs it before any task starts
  }
}
