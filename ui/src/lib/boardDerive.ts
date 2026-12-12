import type { AgentName, Column, FactoryEvent, RunBoard, RunCardData, Station, TaskCard, WorkspaceColumn } from '../api/types';

// ---- columns and grouping
export const COLUMNS: { key: Column; title: string }[] = [
  { key: 'backlog', title: 'Queued' }, { key: 'build', title: 'Building' }, { key: 'verify', title: 'Checking' }, { key: 'done', title: 'Done' }, { key: 'blocked', title: 'Blocked' },
];
export const AGENT_LABEL: Record<AgentName, string> = { manager: 'Manager', builder: 'Builder', tester: 'Tester', reviewer: 'Reviewer' };
export const agentInitials = (a: AgentName): string => AGENT_LABEL[a].slice(0, 2).toUpperCase();

export function groupTasks(tasks: TaskCard[]): Record<Column, TaskCard[]> {
  const out = Object.fromEntries(COLUMNS.map((c) => [c.key, [] as TaskCard[]])) as Record<Column, TaskCard[]>;
  for (const t of tasks) (out[t.column] ?? out.backlog).push(t);
  return out;
}
// ---- task naming: planned tasks, review fixes the factory added after review, and retries of a failed task
export type TaskKind = 'planned' | 'review_fix' | 'retry';
export const taskKind = (id: string): TaskKind => (/^rf\d+-\d+$/.test(id) ? 'review_fix' : /-fix\d+$/.test(id) ? 'retry' : 'planned');
/** "t3" reads "Task 3", "rf1-2" reads "Review fix 2", "t3-fix1" reads "Retry of Task 3". Any other id is shown as it is. */
export function taskLabel(id: string): string {
  const fix = /^rf\d+-(\d+)$/.exec(id); if (fix) return `Review fix ${fix[1]}`;
  const retry = /^(.+)-fix\d+$/.exec(id); if (retry) return `Retry of ${taskLabel(retry[1])}`;
  const n = /^t(\d+)$/.exec(id); return n ? `Task ${n[1]}` : id;
}
export function splitTasks(tasks: TaskCard[]): { planned: TaskCard[]; reviewFixes: TaskCard[] } {
  const isFix = (id: string) => /^rf\d+-\d+$/.test(id.replace(/-fix\d+$/, '')); // a retry of a review fix stays with the review fixes
  return { planned: tasks.filter((t) => !isFix(t.id)), reviewFixes: tasks.filter((t) => isFix(t.id)) };
}
export function reviewFixSummary(fixes: TaskCard[]): string {
  const done = fixes.filter((t) => t.column === 'done').length; const active = fixes.filter((t) => t.column === 'build' || t.column === 'verify').length; const blocked = fixes.filter((t) => t.column === 'blocked').length;
  return [`${done} of ${fixes.length} done`, active ? `${active} in progress` : '', blocked ? `${blocked} blocked` : ''].filter(Boolean).join(', ');
}
/** What the factory is doing for a ticket, in words a person would use. */
export const STAGE_LABEL: Record<Station, string> = { discover: 'Reading the repo', spec: 'Writing the spec', plan: 'Planning', build: 'Building', test: 'Testing', review: 'Reviewing', deploy: 'Deploying', publish: 'Publishing', done: 'Finished' };

export const isActive = (c: TaskCard): boolean => c.column === 'build' || c.column === 'verify';

export const workspaceColumns: { key: WorkspaceColumn; title: string }[] = [
  { key: 'discover', title: 'Discover' }, { key: 'spec', title: 'Spec' }, { key: 'plan', title: 'Plan' }, { key: 'build', title: 'Build' },
  { key: 'verify_review', title: 'Verify and review' }, { key: 'deploy', title: 'Deploy' }, { key: 'done', title: 'Done' }, { key: 'attention', title: 'Needs attention' },
];
export function groupRuns(runs: RunCardData[]): Record<WorkspaceColumn, RunCardData[]> {
  const out = Object.fromEntries(workspaceColumns.map((c) => [c.key, [] as RunCardData[]])) as Record<WorkspaceColumn, RunCardData[]>;
  for (const r of runs) (out[r.column] ?? out.attention).push(r);
  return out;
}

// ---- formatting (zero and missing values always read as zero)
const num = (n: number) => (Number.isFinite(n) ? n : 0);
export function fmtTokens(n: number): string {
  const v = num(n);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(Math.round(v));
}
export const fmtCost = (usd: number): string => `$${num(usd).toFixed(2)}`;
export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.round(num(sec)));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}
export const truncate = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

// ---- phases
export function phaseText(c: TaskCard): string {
  switch (c.phase) {
    case 'building': case 'fixing': return `${c.phase === 'fixing' ? 'revising' : 'building'}, attempt ${Math.max(c.attempt, 1)} of ${c.maxAttempts}`;
    case 'waiting_rate_limit': return `waiting on rate limit${c.waitSec ? `, ${c.waitSec}s` : ''}`;
    default: return c.phase;
  }
}
export function phaseVariant(c: TaskCard): 'info' | 'success' | 'warning' | 'destructive' | 'secondary' {
  if (c.phase === 'done') return 'success';
  if (c.phase === 'failed' || c.column === 'blocked') return 'destructive';
  if (c.phase === 'waiting_rate_limit' || c.phase === 'fixing') return 'warning';
  if (c.phase === 'queued') return 'secondary';
  return 'info';
}

// ---- pipeline
export const STATION_ORDER: Station[] = ['discover', 'spec', 'plan', 'build', 'test', 'review', 'deploy', 'publish'];
export type StepState = 'complete' | 'current' | 'upcoming' | 'stopped';
export function stepperStates(station: Station, status: string): Record<Station, StepState> {
  const idx = STATION_ORDER.indexOf(station);
  const running = status === 'running' || status === 'queued';
  const finished = station === 'done' || status === 'completed' || status === 'completed_with_issues';
  const out = {} as Record<Station, StepState>;
  STATION_ORDER.forEach((s, i) => { out[s] = finished || i < idx ? 'complete' : i === idx ? (running ? 'current' : 'stopped') : 'upcoming'; });
  out.done = finished ? 'complete' : 'upcoming';
  return out;
}

// ---- "what is it doing right now" (the Claude Code status line)
const STATION_PHRASE: Record<Station, string> = {
  discover: 'Reading the repository and its standards', spec: 'Writing the specification', plan: 'Planning the tasks', build: 'Picking the next task',
  test: 'Running the full test suite', review: 'Reviewing the changes', deploy: 'Smoke-testing the deployment', publish: 'Publishing to the fork', done: 'Finished',
};
export function currentAction(b: RunBoard): { text: string; working: boolean } {
  const running = b.run.status === 'running' || b.run.status === 'queued';
  if (!running) {
    if (b.run.status === 'completed' || b.run.status === 'completed_with_issues') return { text: 'Finished', working: false };
    return { text: b.run.stuckOn ? `Stopped: ${b.run.stuckOn}` : `Stopped (${b.run.status.replace(/_/g, ' ')})`, working: false };
  }
  const active = b.tasks.find(isActive);
  if (active) {
    if (active.phase === 'waiting_rate_limit') return { text: `Waiting on the rate limit${active.waitSec ? `, ${active.waitSec}s` : ''}`, working: true };
    return { text: `${AGENT_LABEL[active.agent]} is on ${active.id} ${truncate(active.title, 60)}: ${active.lastEvent?.text ?? phaseText(active)}`, working: true };
  }
  return { text: STATION_PHRASE[b.run.station] ?? 'Working', working: true };
}

// ---- the live feed
export type FeedKind = 'step' | 'phase' | 'verify' | 'station' | 'wait' | 'fail' | 'done' | 'human' | 'info';
export interface FeedChip { text: string; tone?: 'success' | 'warning' | 'destructive' | 'info' | 'secondary' }
export interface FeedEntry {
  id: number; ts: number; kind: FeedKind; tone: 'default' | 'success' | 'warning' | 'destructive'; actor: string; title: string; detail?: string; taskId?: string; milestone: boolean;
  /** the station the run was in when this happened */
  station: string;
  /** short facts shown as badges: commit, attempts, test counts */
  chips: FeedChip[];
  /** a file path or command, shown in monospace after the verb */
  target?: string;
}

const agentName = (a: unknown): string => AGENT_LABEL[a as AgentName] ?? 'Factory';

/** One readable line per meaningful event, oldest first. Internal chatter is dropped. */
export function feedEntries(events: FactoryEvent[], level: 'all' | 'milestones'): FeedEntry[] {
  const hasStations = events.some((e) => e.type === 'station.changed');
  const out: FeedEntry[] = [];
  let station = 'discover';
  for (const e of events) {
    const d = e.data ?? {};
    if (e.type === 'station.changed') station = String(d.station);
    else if (e.type === 'stage.started' && !hasStations) station = String(d.stage);
    const base = { id: e.id, ts: e.ts, taskId: d.taskId ? String(d.taskId) : undefined, station };
    const add = (kind: FeedKind, actor: string, title: string, o: { tone?: FeedEntry['tone']; detail?: string; milestone?: boolean; chips?: FeedChip[]; target?: string } = {}) =>
      out.push({ ...base, kind, tone: o.tone ?? 'default', actor, title, detail: o.detail, milestone: o.milestone ?? false, chips: o.chips ?? [], target: o.target });
    switch (e.type) {
      case 'run.created': add('info', 'Factory', 'created the run', { milestone: true, chips: d.branch ? [{ text: String(d.branch), tone: 'info' }] : [] }); break;
      case 'station.changed': add('station', 'Factory', `moved to the ${d.station} station`, { milestone: true }); break;
      case 'stage.started': if (!hasStations) add('station', 'Factory', `started ${d.stage}`, { milestone: true }); break;
      case 'discover.installing': add('info', 'Factory', 'installing dependencies', { target: d.command ? String(d.command) : undefined, milestone: true, detail: 'This can take several minutes on a large repository.' }); break;
      case 'discover.install': add('info', 'Factory', d.ok ? 'installed dependencies' : 'dependency install failed', { tone: d.ok ? 'success' : 'warning', milestone: true }); break;
      case 'discover.summarising': add('info', 'Factory', 'summarising the repo standards', { milestone: true }); break;
      case 'task.started': add('phase', 'Manager', `started task ${d.taskId}`, { detail: d.title ? String(d.title) : undefined, milestone: true }); break;
      case 'task.phase': {
        const p = String(d.phase);
        const withAttempt = (p === 'building' || p === 'fixing') && d.attempt ? ` (attempt ${d.attempt})` : '';
        if (p === 'done' || p === 'failed') break; // task.done / task.failed carry the result
        add('phase', agentName(d.agent), p, { chips: withAttempt ? [{ text: `attempt ${d.attempt}`, tone: 'secondary' }] : [] });
        break;
      }
      case 'agent.step': {
        const m = /^(wrote|edited|read|listed|searched for|ran)\s+([\s\S]*)$/.exec(String(d.summary ?? ''));
        if (m) add('step', agentName(d.agent), m[1]!, { target: m[2] });
        else add('step', agentName(d.agent), String(d.summary ?? 'worked'));
        break;
      }
      case 'build.done': add('phase', 'Builder', 'finished building', {
        detail: d.summary ? String(d.summary) : undefined,
        chips: [
          ...(d.steps ? [{ text: `${d.steps} steps`, tone: 'secondary' as const }] : []),
          ...(d.exhausted ? [{ text: 'ran out of steps', tone: 'warning' as const }] : []),
          ...(d.commit ? [{ text: String(d.commit).slice(0, 8), tone: 'info' as const }] : []),
        ],
      }); break;
      case 'verify.result': {
        const t = d.tests as { passed: number; failed: number } | undefined;
        const nv = Array.isArray(d.notVerified) ? d.notVerified.length : 0;
        add('verify', 'Tester', d.passed ? 'verification passed' : 'verification failed', {
          tone: d.passed ? 'success' : 'destructive', milestone: true,
          chips: [
            ...(t ? [{ text: `${t.passed} passed`, tone: 'success' as const }, ...(t.failed ? [{ text: `${t.failed} failed`, tone: 'destructive' as const }] : [])] : []),
            ...(d.hiddenFiles ? [{ text: `${d.hiddenFiles} hidden test files`, tone: 'info' as const }] : []),
            ...(nv ? [{ text: `${nv} not verified`, tone: 'warning' as const }] : []),
          ],
        });
        break;
      }
      case 'task.done': add('done', 'Builder', `completed task ${d.taskId}`, {
        tone: 'success', milestone: true,
        chips: [
          ...(d.commit ? [{ text: String(d.commit).slice(0, 8), tone: 'info' as const }] : []),
          ...(d.attempts ? [{ text: `${d.attempts} ${Number(d.attempts) === 1 ? 'attempt' : 'attempts'}`, tone: 'secondary' as const }] : []),
          ...(d.tests ? [{ text: `${(d.tests as { passed: number }).passed} tests passed`, tone: 'success' as const }] : []),
        ],
      }); break;
      case 'task.failed': add('fail', 'Builder', `could not complete task ${d.taskId}`, { tone: 'destructive', detail: d.reason ? String(d.reason) : undefined, milestone: true }); break;
      case 'llm.rate_limited': add('wait', 'Factory', 'waiting on the rate limit', {
        tone: 'warning', detail: d.model ? `Model ${d.model}` : undefined,
        chips: [...(d.waitMs ? [{ text: `${Math.round(Number(d.waitMs) / 1000)}s`, tone: 'warning' as const }] : []), ...(d.reason ? [{ text: String(d.reason), tone: 'secondary' as const }] : [])],
      }); break;
      case 'llm.retry': add('wait', 'Factory', 'retrying the model call', { tone: 'warning', detail: d.error ? String(d.error).slice(0, 120) : undefined }); break;
      case 'llm.failover': add('info', 'Factory', 'switched model automatically', { detail: `${d.from} -> ${d.to}` }); break;
      case 'escalation.raised': add('fail', 'Factory', 'asked for help', { tone: 'warning', detail: d.reason ? String(d.reason) : undefined, milestone: true }); break;
      case 'human_input': add('human', 'Operator', String(d.kind ?? 'input').replace(/_/g, ' '), { detail: String(d.detail ?? d.text ?? ''), milestone: true }); break;
      case 'change.queued': add('human', 'Operator', 'change request queued', { detail: d.text ? String(d.text) : undefined, milestone: true }); break;
      case 'assumption': add('info', 'Manager', 'recorded an assumption', { detail: d.what ? String(d.what) : undefined, milestone: true }); break;
      case 'ticket.created': add('info', 'Factory', 'raised a ticket', { tone: 'warning', detail: d.title ? String(d.title) : undefined, milestone: true }); break;
      case 'publish.branch': case 'publish.trunk': case 'publish.tag': add('done', 'Factory', e.type.replace('.', ' '), { tone: 'success', detail: String(d.tag ?? d.branch ?? d.commit ?? ''), milestone: true }); break;
      case 'run.completed': add('done', 'Factory', `run ${String(d.status).replace(/_/g, ' ')}`, { tone: d.status === 'completed' ? 'success' : 'warning', milestone: true }); break;
      case 'run.failed': add('fail', 'Factory', 'run failed', { tone: 'destructive', detail: d.error ? String(d.error) : undefined, milestone: true }); break;
      default: break;
    }
  }
  return level === 'milestones' ? out.filter((x) => x.milestone) : out;
}

/** A rate-limit pause is the factory waiting, not a failure: word it that way. */
export function stuckLabel(stuckOn: string): string {
  return /^rate limit/i.test(stuckOn) ? `Waiting on ${stuckOn}` : `Stuck on: ${stuckOn}`;
}
export function plural(n: number, word: string): string { return `${n} ${word}${n === 1 ? '' : 's'}`; }
