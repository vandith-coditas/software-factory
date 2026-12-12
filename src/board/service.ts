import { PlanSchema, ReportSchema } from '../schemas';
import type { Factory } from '../factory';
import { buildRunBoard } from './runBoard';
import { renderStatus } from './status';
import type { RunBoard, RunCardData, WorkspaceBoard } from './types';
import { projectSummary, ticketViews, type TicketView } from '../work/service';
import { buildWorkspaceBoard, describeIssues } from './workspaceBoard';

type Deps = Pick<Factory, 'store' | 'artifacts' | 'config'>;

export function boardFor(f: Deps, runId: string, now = Date.now()): RunBoard | undefined {
  const run = f.store.getRun(runId); if (!run) return undefined;
  const cfg = f.config.get();
  return buildRunBoard({
    run, plan: f.artifacts.readOptional(runId, 'plan.json', PlanSchema) ?? null, events: f.store.listEvents(runId, 0, 20000),
    meter: f.store.meterDetail(runId), escalations: f.store.listEscalations(runId), pricing: cfg.pricing, maxAttempts: cfg.limits.maxBuildRetries + 1, now,
  });
}
/** For a run that finished with issues: what is left open, read from its report. */
function withIssues(f: Deps, c: RunCardData): RunCardData {
  if (c.status !== 'completed_with_issues') return c;
  const report = f.artifacts.readOptional(c.id, 'report.json', ReportSchema);
  return report ? { ...c, issues: describeIssues(report) } : c;
}
export function workspaceFor(f: Deps): WorkspaceBoard {
  const runs = f.store.listRuns();
  const w = buildWorkspaceBoard(runs.map((r) => boardFor(f, r.id)).filter((b): b is RunBoard => Boolean(b)), runs.reduce((n, r) => n + f.store.countHumanInputs(r.id), 0));
  return { ...w, runs: w.runs.map((c) => withIssues(f, c)) };
}
export function statusFor(f: Deps, runId: string, now = new Date()): string | undefined {
  const b = boardFor(f, runId, now.getTime()); return b && renderStatus(b, f.config.get().team.name, now);
}
export function writeStatus(f: Deps, runId: string): void { const s = statusFor(f, runId); if (s) f.artifacts.write(runId, 'status.txt', s); }
export function taskDetailFor(f: Deps, runId: string, taskId: string) {
  const b = boardFor(f, runId); const card = b?.tasks.find((t) => t.id === taskId);
  const task = f.artifacts.readOptional(runId, 'plan.json', PlanSchema)?.tasks.find((t) => t.id === taskId);
  if (!card || !task) return undefined;
  const events = f.store.listEvents(runId, 0, 20000).filter((e) => e.data.taskId === taskId || e.data.label === `build.${taskId}`);
  return { card, task, events, verify: f.artifacts.readRaw(runId, `verify/${taskId}.json`) ?? null };
}

export interface ProjectBoard {
  project: ReturnType<typeof projectSummary>;
  queue: TicketView[]; blocked: TicketView[]; cards: RunCardData[]; stats: WorkspaceBoard['stats'];
}

/** A project's board: the To-do queue, one card per ticket that has a run, and the tickets that need a person. */
export function projectBoardFor(f: Deps & Pick<Factory, 'runner'>, projectId: string): ProjectBoard | undefined {
  const project = f.store.getProject(projectId); if (!project) return undefined;
  const views = ticketViews(f, projectId);
  const byRun = new Map(views.filter((v) => v.runId).map((v) => [v.runId!, v]));
  const boards = f.store.listRuns().filter((r) => r.projectId === projectId).map((r) => boardFor(f, r.id)).filter((b): b is RunBoard => Boolean(b));
  const ws = buildWorkspaceBoard(boards, 0);
  const cards = ws.runs.map((c): RunCardData => {
    const t = byRun.get(c.id);
    return withIssues(f, { ...c, ticketId: t?.id, ticketStatus: t?.status, title: t?.title ?? c.requirement, amendments: t?.amendments ?? 0 });
  });
  const tickets = views.filter((v) => v.kind === 'ticket');
  return {
    project: projectSummary(f, project),
    queue: tickets.filter((t) => t.status === 'todo'),
    blocked: tickets.filter((t) => t.status === 'blocked'),
    cards, stats: ws.stats,
  };
}
