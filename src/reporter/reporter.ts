import type { ConfigService } from '../config/service';
import type { EventBus } from '../events/bus';
import { boardFor, writeStatus } from '../board/service';
import { stationOf } from '../board/events';
import { costOf } from '../board/cost';
import type { ArtifactStore } from '../store/artifacts';
import type { Store } from '../store/store';
import { FloorClient, pipelineMessage, heartbeatMessage, doneMessage, teamPipelineMessage, teamHeartbeatMessage, statusOf, type FloorFetch, type RunSnapshot } from './floor';

export interface ReportPayload {
  runId: string; ts: number; stage: string; status: string; tasksDone: number; tasksTotal: number; currentTask?: string;
  commits: string[]; tests: { passed: number; failed: number }; tokens: { input: number; output: number; calls: number };
  costUsd: number; station: string; currentTaskTitle?: string; stuckOn?: string; humanInputs: number; assumptions: number; escalations: number; elapsedSec: number;
}

const TRIGGERS = ['task.done', 'task.failed', 'run.completed', 'escalation.raised', 'human_input', 'stage.completed'];
const COALESCE_MS = 2000, MIN_STALL_MS = 300_000;
const TERMINAL = new Set(['completed', 'completed_with_issues', 'failed']);

/** Links for the tile: the repo (from the pull request, or the run's repo when it is a web URL), the pull request, and a live deploy URL if one is configured. */
export function linksFor(i: { pr?: string; runRepo: string; deploy?: string | null }): Record<string, string> {
  const out: Record<string, string> = {};
  const repo = i.pr ? i.pr.replace(/\/pull\/\d+.*$/, '') : /^https?:\/\//i.test(i.runRepo) ? i.runRepo.replace(/\.git$/, '') : undefined;
  if (repo) out.repo = repo;
  if (i.pr) out.pr = i.pr;
  if (i.deploy) out.deploy = i.deploy;
  return out;
}

export class Reporter {
  private timer?: NodeJS.Timeout; private unsubscribe?: () => void;
  private client: FloorClient;
  private teamAnnounced = false; private builtAt = 0;
  private announced = new Set<string>(); private doneSent = new Set<string>(); private pending = new Map<string, NodeJS.Timeout>();

  constructor(private d: { store: Store; bus: EventBus; config: ConfigService; artifacts?: ArtifactStore; fetchFn?: FloorFetch; log?: (line: string) => void; /** idle heartbeats wait for a ticket created after this reporter was built; tickets from earlier sessions do not count */ onlyNewTickets?: boolean }) {
    this.builtAt = Date.now();
    this.client = new FloorClient({
      url: () => d.config.reporterTarget().url, token: () => d.config.reporterTarget().token, fetchFn: d.fetchFn,
      onSend: (type, status) => d.log?.(`[floor] ${type} -> ${status}`),
      onEvent: (runId, type, data) => this.safeEmit(runId, type, data),
    });
  }

  get unauthorized(): boolean { return this.client.unauthorized; }

  /** Every event of the run, read in pages. A long run passes any single page, and counts and the stall check must see the newest events. */
  private allEvents(runId: string) {
    const out: ReturnType<Store['listEvents']> = [];
    for (let after = 0; ;) { const page = this.d.store.listEvents(runId, after, 5000); out.push(...page); if (page.length < 5000) return out; after = page[page.length - 1]!.id; }
  }

  payloadFor(runId: string): ReportPayload {
    const run = this.d.store.getRun(runId)!;
    const ev = this.allEvents(runId);
    const done = ev.filter((e) => e.type === 'task.done');
    const started = ev.filter((e) => e.type === 'task.started');
    const finished = new Set(ev.filter((e) => e.type === 'task.done' || e.type === 'task.failed').map((e) => e.data.taskId));
    const current = [...started].reverse().find((e) => !finished.has(e.data.taskId));
    const planEv = ev.filter((e) => e.type === 'stage.completed' && e.data.stage === 'plan').pop();
    let passed = 0, failed = 0;
    const latest = new Map<string, { passed: number; failed: number }>(); // latest counts per task wins (verify.result and task.done both carry them)
    for (const e of ev) if ((e.type === 'verify.result' || e.type === 'task.done') && e.data.tests) latest.set(String(e.data.taskId), e.data.tests as any);
    for (const v of latest.values()) { passed += v.passed; failed += v.failed; }
    const m = this.d.store.meterTotals(runId);
    const board = this.d.artifacts ? boardFor({ store: this.d.store, artifacts: this.d.artifacts, config: this.d.config }, runId) : undefined;
    return {
      runId, ts: Date.now(), stage: run.stage, status: run.status, tasksDone: done.length,
      tasksTotal: Number(planEv?.data.tasks ?? started.length), currentTask: current ? String(current.data.taskId) : undefined,
      commits: done.map((e) => String(e.data.commit ?? '')).filter(Boolean), tests: { passed, failed },
      tokens: { input: m.inputTokens, output: m.outputTokens, calls: m.calls }, costUsd: board?.totals.costUsd ?? 0,
      station: board?.run.station ?? stationOf(run.stage), currentTaskTitle: board?.tasks.find((t) => t.column === 'build' || t.column === 'verify')?.title, stuckOn: board?.run.stuckOn,
      humanInputs: this.d.store.countHumanInputs(runId), assumptions: this.d.store.listAssumptions(runId).length,
      escalations: this.d.store.listEscalations(runId).length, elapsedSec: Math.round((Date.now() - run.createdAt) / 1000),
    };
  }

  /** What the Floor needs to know about a run right now. Usage is a running total since the run began. */
  snapshotFor(runId: string): RunSnapshot {
    const p = this.payloadFor(runId);
    const cfg = this.d.config.get();
    const openEscalations = this.d.store.listEscalations(runId).filter((e) => e.status === 'open').length;
    const events = this.allEvents(runId);
    const lastTs = events.length ? events[events.length - 1].ts : (this.d.store.getRun(runId)?.createdAt ?? Date.now());
    const stalled = p.status === 'running' && openEscalations === 0 && Date.now() - lastTs > Math.max(3 * cfg.reporter.intervalSec * 1000, MIN_STALL_MS);
    const byModel = this.d.store.meterByModel(runId).map((m) => {
      const priced = cfg.pricing[`${m.provider}:${m.model}`];
      return { model: m.model, inputTokens: m.inputTokens, outputTokens: m.outputTokens, cacheReadTokens: 0, ...(priced ? { costUsd: costOf(cfg.pricing, m.provider, m.model, m.inputTokens, m.outputTokens) } : {}) };
    });
    return {
      runId, stage: p.stage, runStatus: p.status, openEscalations, stalled,
      now: p.currentTaskTitle ? `Working on: ${p.currentTaskTitle}` : `Stage ${p.stage}`,
      done: p.tasksDone, total: Math.max(p.tasksTotal, p.tasksDone), tests: p.tests,
      agentsActive: p.status === 'running' && openEscalations === 0 ? 1 : 0, humanInterventions: p.humanInputs,
      links: linksFor({ pr: this.report(runId)?.publish?.pr?.url, runRepo: this.d.store.getRun(runId)?.repo ?? '', deploy: this.d.config.floorDeployUrl() }), usage: { byModel, llmCalls: p.tokens.calls },
    };
  }

  /** Runs to heartbeat: those in flight, including ones waiting on a person (so the tile never goes STALLED while a human is needed). */
  activeRunIds(): string[] {
    return this.d.store.listRuns()
      .filter((r) => r.status === 'running' || r.status === 'queued' || (!TERMINAL.has(r.status) && r.status !== 'interrupted' && this.d.store.listEscalations(r.id).some((e) => e.status === 'open')))
      .map((r) => r.id);
  }

  /** Refresh status.txt (slide-20 block). Never breaks the run. */
  private status(runId: string): void {
    if (!this.d.artifacts) return;
    try { writeStatus({ store: this.d.store, artifacts: this.d.artifacts, config: this.d.config }, runId); } catch { /* ignore */ }
  }

  private safeEmit(runId: string, type: string, data: Record<string, unknown>) { try { this.d.bus.emit(runId, type, data); } catch { /* reporting must never break the run */ } }

  private doneText(runId: string): string {
    const rep = this.report(runId);
    return rep ? `${rep.status}: ${rep.tasksDone}/${rep.tasksTotal} tasks done, ${rep.tests.passed} tests passed` : 'Run finished';
  }

  private report(runId: string): { status: string; tasksDone: number; tasksTotal: number; tests: { passed: number }; publish?: { pr?: { url: string } } } | undefined {
    try { const t = this.d.artifacts?.readText(runId, 'report.json'); return t ? JSON.parse(t) : undefined; } catch { return undefined; }
  }

  /** Report the run's current state to the Floor: `pipeline` once, then `heartbeat`s, then `done` once. Never throws. */
  async send(runId: string): Promise<boolean> {
    this.status(runId);
    let snap: RunSnapshot;
    try { snap = this.snapshotFor(runId); } catch (e) { this.safeEmit(runId, 'reporter.error', { error: (e as Error).message }); return false; }
    const msgs: object[] = [];
    if (!this.announced.has(runId)) { msgs.push(pipelineMessage(snap)); this.announced.add(runId); }
    if (statusOf(snap) === 'done') {
      if (!this.doneSent.has(runId)) { msgs.push(doneMessage(snap, this.doneText(runId))); this.doneSent.add(runId); }
    } else { this.doneSent.delete(runId); msgs.push(heartbeatMessage(snap)); }
    const target = this.d.config.reporterTarget();
    if (!target.url || !target.token) return false;
    let ok = true;
    for (const m of msgs) ok = (await this.client.send(m as any)) && ok;
    return ok;
  }

  /** True once a project is set up and has at least one ticket: only then does the team heartbeat start. */
  teamReady(): boolean {
    try { return this.d.store.listProjects().some((p) => this.d.store.listItems(p.id).some((i) => !this.d.onlyNewTickets || i.createdAt >= this.builtAt)); } catch { return false; }
  }

  /** Keeps the Floor tile alive while no run is active: stages once, then a heartbeat that leaves stage and status alone. Never throws. */
  async sendIdle(): Promise<boolean> {
    try {
      const t = this.d.config.reporterTarget();
      if (!t.url || !t.token || !this.teamReady()) return false;
      let ok = true;
      if (!this.teamAnnounced) { this.teamAnnounced = true; ok = (await this.client.send(teamPipelineMessage() as any)) && ok; }
      return (await this.client.send(teamHeartbeatMessage() as any)) && ok;
    } catch { return false; }
  }

  /** Event-triggered sends share one trailing timer per run so a burst of events is one message. */
  private coalesce(runId: string, immediate = false): void {
    if (immediate) { const t = this.pending.get(runId); if (t) clearTimeout(t); this.pending.delete(runId); void this.send(runId); return; }
    if (this.pending.has(runId)) return;
    const t = setTimeout(() => { this.pending.delete(runId); void this.send(runId); }, COALESCE_MS);
    t.unref?.();
    this.pending.set(runId, t);
  }

  start(): void {
    this.stop();
    const tick = () => { const ids = this.activeRunIds(); for (const id of ids) void this.send(id); if (ids.length === 0) void this.sendIdle(); };
    this.timer = setInterval(tick, this.d.config.get().reporter.intervalSec * 1000);
    const first = setTimeout(tick, 1500); first.unref?.(); // the first report goes out now, not a whole interval from now
    this.unsubscribe = this.d.bus.subscribe((e) => { if (TRIGGERS.includes(e.type)) { this.status(e.runId); this.coalesce(e.runId, e.type === 'run.completed'); } });
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
    this.unsubscribe?.(); this.unsubscribe = undefined;
  }
}
