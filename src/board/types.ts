import type { RunRow, EventRow, EscalationRow, MeterDetailRow } from '../store/store';
import type { Plan } from '../schemas';
import type { Pricing } from './cost';
import type { ItemView } from '../work/status';

export type Phase = 'queued' | 'building' | 'verifying' | 'fixing' | 'committing' | 'waiting_rate_limit' | 'done' | 'failed';
export type AgentName = 'manager' | 'builder' | 'tester' | 'reviewer';
export type Column = 'backlog' | 'build' | 'verify' | 'done' | 'blocked';
export type Station = 'discover' | 'spec' | 'plan' | 'build' | 'test' | 'review' | 'deploy' | 'publish' | 'done';

export interface TokenCount { input: number; output: number; calls: number }
export interface TaskCard {
  id: string; title: string; column: Column; phase: Phase; agent: AgentName; attempt: number; maxAttempts: number;
  tests?: { passed: number; failed: number }; commit?: string; note?: string; tokens: TokenCount; costUsd: number;
  startedAt?: number; endedAt?: number; lastEvent?: { ts: number; text: string }; waitSec?: number;
}
export interface RunBoard {
  run: { id: string; requirement: string; status: string; station: Station; elapsedSec: number; stuckOn?: string };
  totals: { tasksDone: number; tasksTotal: number; tests: { passed: number; failed: number }; commits: number; tokens: TokenCount; costUsd: number };
  tasks: TaskCard[]; escalations: number;
}
export interface BoardInput {
  run: RunRow; plan: Plan | null; events: EventRow[]; meter: MeterDetailRow[]; escalations: EscalationRow[];
  pricing: Pricing; maxAttempts: number; now: number;
}
export type WorkspaceColumn = 'discover' | 'spec' | 'plan' | 'build' | 'verify_review' | 'deploy' | 'done' | 'attention';
export interface RunCardData {
  id: string; requirement: string; status: string; column: WorkspaceColumn; station: Station;
  tasksDone: number; tasksTotal: number; currentTask?: string; currentAgent?: AgentName;
  tokens: number; elapsedSec: number; needsAttention: boolean; stuckOn?: string; openEscalations: number;
  ticketId?: string; ticketStatus?: ItemView; title?: string; amendments?: number; issues?: string;
}
export interface WorkspaceBoard { runs: RunCardData[]; stats: { active: number; tasksDone: number; tokens: number; humanInputs: number } }
