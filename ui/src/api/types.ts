export interface RunRow { id: string; repo: string; requirement: string; status: string; stage: string; branch: string; workdir: string; createdAt: number; updatedAt: number; projectId?: string; itemId?: string }
export interface FactoryEvent { id: number; runId: string; ts: number; type: string; data: Record<string, any> }
export interface Task { id: string; title: string; description: string; status: 'pending' | 'running' | 'done' | 'failed' | 'parked'; commit?: string; note?: string; dependsOn: string[] }
export interface Plan { tasks: Task[] }
export interface Assumption { what: string; why: string; alternative: string; reverse: string }
export interface Escalation { id: number; runId: string; taskId: string; kind: string; reason: string; status: string; answer: string | null; ts: number }
export interface GateResult { name: string; blocking: boolean; passed: boolean; verified: boolean; detail: string }
export interface Review { gates: GateResult[]; findings: { kind: string; severity: string; file?: string; message: string }[]; passed: boolean }
export interface Report { status: string; tasksDone: number; tasksTotal: number; commits: string[]; tests: { passed: number; failed: number }; tokens: { input: number; output: number; calls: number }; humanInputs: number; assumptions: number; escalations: number; notVerified: string[]; tickets: number; elapsedSec: number; publish?: { branch?: string; trunkCommit?: string; tag?: string; skipped: string[]; pr?: { number: number; url: string; state: 'open' | 'auto_merge' | 'merged' } } }
export interface RunDetail {
  run: RunRow; spec: any | null; plan: Plan | null; conventions: any | null; review: Review | null; deploy: { ok: boolean; verified: boolean; detail: string } | null; report: Report | null;
  assumptions: Assumption[]; escalations: Escalation[]; humanInputs: { ts: number; kind: string; detail: string }[];
  meter: { inputTokens: number; outputTokens: number; calls: number; ms: number };
}
export interface ConfigResponse {
  config: { providers: Record<string, { baseUrl: string; apiKeyEnv?: string; apiKey?: string; rpm?: number }>; models: Record<string, { provider: string; model: string; contextTokens?: number }>; fallback: { provider: string; model: string }[];
    limits: { maxBuildRetries: number; maxEscalationsPerRun: number; maxFeedbackRounds: number; maxTaskTokens: number; commandTimeoutSec: number }; reporter: { url: string | null; token: string | null; intervalSec: number }; gates: { disabled: string[] }; deploy: { smokePath: string; startTimeoutSec: number }; publish: { enabled: boolean; remote: string; trunk: string; tagPrefix: string; pushBranch: boolean; mergeToTrunk: boolean }; revealMode: boolean; git: { name: string; email: string } };
  keys: Record<string, boolean>; roles: string[]; reporterUnauthorized: boolean;
  reveal: { on: boolean; problems: { role: string; provider: string; model: string; reason: string }[] };
}

// ---- boards (mirror src/board/types.ts; field names must match)
export type Phase = 'queued' | 'building' | 'verifying' | 'fixing' | 'committing' | 'waiting_rate_limit' | 'done' | 'failed';
export type Column = 'backlog' | 'build' | 'verify' | 'done' | 'blocked';
export type AgentName = 'manager' | 'builder' | 'tester' | 'reviewer';
export type Station = 'discover' | 'spec' | 'plan' | 'build' | 'test' | 'review' | 'deploy' | 'publish' | 'done';
export interface TokenCount { input: number; output: number; calls: number }
export interface TaskCard { id: string; title: string; column: Column; phase: Phase; agent: AgentName; attempt: number; maxAttempts: number; tests?: { passed: number; failed: number }; commit?: string; note?: string; tokens: TokenCount; costUsd: number; startedAt?: number; endedAt?: number; lastEvent?: { ts: number; text: string }; waitSec?: number }
export interface RunBoard { run: { id: string; requirement: string; status: string; station: Station; elapsedSec: number; stuckOn?: string }; totals: { tasksDone: number; tasksTotal: number; tests: { passed: number; failed: number }; commits: number; tokens: TokenCount; costUsd: number }; tasks: TaskCard[]; escalations: number }
export type WorkspaceColumn = 'discover' | 'spec' | 'plan' | 'build' | 'verify_review' | 'deploy' | 'done' | 'attention';
export interface RunCardData { id: string; requirement: string; status: string; column: WorkspaceColumn; station: Station; tasksDone: number; tasksTotal: number; currentTask?: string; currentAgent?: AgentName; tokens: number; elapsedSec: number; needsAttention: boolean; stuckOn?: string; openEscalations: number; ticketId?: string; ticketStatus?: TicketStatus; title?: string; amendments?: number; issues?: string }
export interface WorkspaceBoard { runs: RunCardData[]; stats: { active: number; tasksDone: number; tokens: number; humanInputs: number } }
export interface TaskDetail { card: TaskCard; task: Task & { files?: string[]; acceptance?: string; test?: string }; events: FactoryEvent[]; verify: { steps?: { name: string; ok: boolean; output: string }[]; tests?: { passed: number; failed: number }; passed?: boolean } | null }

// ---- projects and tickets (mirror src/work/service.ts and src/board/service.ts)
export type TicketStatus = 'todo' | 'in_progress' | 'done' | 'blocked' | 'cancelled';
export interface TicketView { id: string; kind: 'ticket' | 'amendment'; title: string; description: string; status: TicketStatus; runId?: string; parentId?: string; note?: string; createdAt: number; amendments: number }
export interface ProjectSummary { id: string; name: string; repo: string; paused: boolean; envKeys: string[]; counts: Record<TicketStatus, number>; current?: { id: string; title: string; status: TicketStatus; runId?: string } }
export interface ProjectBoard { project: ProjectSummary; queue: TicketView[]; blocked: TicketView[]; cards: RunCardData[]; stats: WorkspaceBoard['stats'] }

export interface SpanNode {
  spanId: string; parentId: string | null; kind: 'stage' | 'task' | 'attempt' | 'llm' | 'tool' | 'verify' | 'check' | 'commit' | 'merge'; name: string;
  startTs: number; endTs?: number; durationMs?: number; status: 'ok' | 'error' | 'cancelled'; attrs: Record<string, string | number | boolean | undefined>; error?: string; children: SpanNode[];
}
export interface HandoffRow { ts: number; from: string; to: string; kind: string; summary: string; taskId?: string; blob?: string; parentId: string | null }
export interface TraceResponse { spans: SpanNode[]; handoffs: HandoffRow[]; degraded: boolean }
export interface TranscriptItem { kind: 'prompt' | 'thought' | 'tool' | 'handoff' | 'verify' | 'commit' | 'merge' | 'attempt'; ts: number; spanId?: string; title: string; detail?: string; blob?: string; ok?: boolean; from?: string; to?: string }
