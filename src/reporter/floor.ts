/**
 * Factory Floor wire format and transport. This is the only module that knows the Floor's JSON shapes.
 * Never throws into a run; the token never leaves this file except in the Authorization header.
 */
export const STAGES = ['discover', 'spec', 'plan', 'build', 'verify', 'review', 'deploy', 'publish'] as const;
export type FloorStatus = 'working' | 'waiting_on_human' | 'blocked' | 'done';

export interface UsageTotals { byModel: { model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd?: number }[]; llmCalls: number }
export interface RunSnapshot {
  runId: string; stage: string; runStatus: string; openEscalations: number; stalled: boolean; now: string;
  done: number; total: number; tests: { passed: number; failed: number }; agentsActive: number; humanInterventions: number;
  /** name to URL, e.g. repo, pr, deploy */
  links: Record<string, string>; usage: UsageTotals;
}

const TERMINAL_OK = new Set(['completed', 'completed_with_issues']);

export function statusOf(s: Pick<RunSnapshot, 'runStatus' | 'openEscalations' | 'stalled'>): FloorStatus {
  if (TERMINAL_OK.has(s.runStatus)) return 'done';
  if (s.runStatus === 'failed' || s.stalled) return 'blocked';
  if (s.openEscalations > 0) return 'waiting_on_human';
  return 'working';
}

const stageOf = (stage: string): string => ((STAGES as readonly string[]).includes(stage) ? stage : stage === 'finished' ? STAGES[STAGES.length - 1] : STAGES[0]);

/** The guide's shape: { repo: url, deploy: url }, at most 5, http(s) only. */
const linksOf = (l: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(l).filter(([k, v]) => k && /^https?:\/\//i.test(v)).slice(0, 5));

const usageOf = (u: UsageTotals) => ({
  by_model: u.byModel.map((m) => ({
    model: m.model, input_tokens: m.inputTokens, output_tokens: m.outputTokens, cache_read_tokens: m.cacheReadTokens,
    ...(m.costUsd !== undefined ? { cost_usd: m.costUsd } : {}),
  })),
  llm_calls: u.llmCalls,
});

export function pipelineMessage(s: RunSnapshot) {
  return { type: 'pipeline', run_id: s.runId, stages: [...STAGES], stage: stageOf(s.stage) };
}

export function heartbeatMessage(s: RunSnapshot) {
  return {
    type: 'heartbeat', run_id: s.runId, stage: stageOf(s.stage), status: statusOf(s), now: s.now.slice(0, 200),
    progress: { done: s.done, total: s.total }, tests: s.tests, agents_active: s.agentsActive,
    human_interventions: s.humanInterventions, links: linksOf(s.links), usage: usageOf(s.usage),
  };
}

/** Before and between runs: tells the Floor the factory is alive. No stage and no status, so a finished tile keeps its finish time. */
export const teamPipelineMessage = () => ({ type: 'pipeline', stages: [...STAGES] });
export const teamHeartbeatMessage = () => ({ type: 'heartbeat', stage: STAGES[0], now: 'Idle, waiting for the next ticket' });

export function doneMessage(s: RunSnapshot, message: string) {
  return { type: 'done', run_id: s.runId, message: message.slice(0, 200), links: linksOf(s.links), usage: usageOf(s.usage) };
}

export type FloorFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) =>
  Promise<{ ok: boolean; status: number; json?: () => Promise<any>; headers?: { get(k: string): string | null } }>;

type Msg = { type: string; run_id?: string; [k: string]: unknown };
const WINDOW_MS = 60_000, MAX_PER_WINDOW = 30, DEFAULT_BACKOFF_MS = 30_000, MAX_BUFFER = 200;

export class FloorClient {
  private buffer: Msg[] = [];
  private stamps: number[] = [];
  private backoffUntil = 0;
  private chain: Promise<unknown> = Promise.resolve();
  private fetchFn: FloorFetch; private now: () => number;
  unauthorized = false;

  constructor(private d: { url: () => string | null; token: () => string | null; fetchFn?: FloorFetch; now?: () => number; /** type and HTTP status (or 'error') of each delivery attempt; never the token */ onSend?: (type: string, status: number | 'error') => void; onEvent?: (runId: string, type: string, data: Record<string, unknown>) => void }) {
    this.fetchFn = d.fetchFn ?? ((u, i) => fetch(u, i) as any);
    this.now = d.now ?? Date.now;
  }

  /** Events belong to a run; team-level messages have none, so a problem with one is only counted. */
  private emit(runId: string | undefined, type: string, data: Record<string, unknown>) { if (!runId) return; try { this.d.onEvent?.(runId, type, data); } catch { /* never break a run */ } }

  /** Queue a message and try to deliver everything pending. Never throws. */
  send(msg: Msg): Promise<boolean> {
    if (!this.d.url() || !this.d.token()) return Promise.resolve(false);
    this.enqueue(msg);
    const turn = this.chain.then(() => this.drain());
    this.chain = turn.catch(() => false);
    return turn.catch(() => false);
  }

  private enqueue(msg: Msg) {
    this.buffer = this.buffer.filter((m) => !(m.run_id === msg.run_id && m.type === msg.type)); // latest state per run and type wins
    this.buffer.push(msg);
    if (this.buffer.length > MAX_BUFFER) this.buffer.splice(0, this.buffer.length - MAX_BUFFER);
  }

  private async drain(): Promise<boolean> {
    const url = this.d.url(), token = this.d.token();
    if (!url || !token) return false;
    while (this.buffer.length) {
      const t = this.now();
      if (t < this.backoffUntil) return false;
      this.stamps = this.stamps.filter((s) => t - s < WINDOW_MS);
      if (this.stamps.length >= MAX_PER_WINDOW) return false;
      const msg = this.buffer[0];
      try {
        const res = await this.fetchFn(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(msg), signal: AbortSignal.timeout(5000) });
        this.stamps.push(t);
        try { this.d.onSend?.(msg.type, res.status); } catch { /* logging never breaks a run */ }
        if (res.ok) { this.buffer.shift(); this.unauthorized = false; continue; }
        if (res.status === 429) { const ra = Number(res.headers?.get('retry-after')); this.backoffUntil = t + (ra > 0 ? ra * 1000 : DEFAULT_BACKOFF_MS); return false; }
        if (res.status === 401) { if (!this.unauthorized) { this.unauthorized = true; this.emit(msg.run_id, 'reporter.unauthorized', {}); } return false; }
        if (res.status === 400) { const body = await res.json?.().catch(() => ({})); this.emit(msg.run_id, 'reporter.error', { status: 400, type: msg.type, problems: body?.problems ?? [] }); this.buffer.shift(); continue; }
        this.emit(msg.run_id, 'reporter.error', { status: res.status, buffered: this.buffer.length });
        return false;
      } catch (e) {
        try { this.d.onSend?.(msg.type, 'error'); } catch { /* logging never breaks a run */ }
        this.emit(msg.run_id, 'reporter.error', { error: (e as Error).message.split(token).join('***'), buffered: this.buffer.length });
        return false;
      }
    }
    return true;
  }
}
