import type { FactoryEvent, Plan } from '../api/types';

export const STAGES = ['discover', 'spec', 'plan', 'build', 'verify', 'review', 'deploy'] as const;
export type StageState = 'pending' | 'running' | 'done';

export function stageStates(runStage: string, runStatus: string): Record<(typeof STAGES)[number], StageState> {
  const stage = runStage === 'feedback' ? 'build' : runStage;
  const idx = (STAGES as readonly string[]).indexOf(stage);
  const finished = stage === 'finished';
  return Object.fromEntries(STAGES.map((s, i) => [s, finished || i < idx ? 'done' : i === idx && runStatus === 'running' ? 'running' : 'pending'])) as Record<(typeof STAGES)[number], StageState>;
}

export function statusVariant(status: string): 'success' | 'warning' | 'info' | 'destructive' | 'secondary' {
  switch (status) {
    case 'completed': return 'success';
    case 'completed_with_issues': case 'interrupted': return 'warning';
    case 'running': return 'info';
    case 'failed': case 'blocked': return 'destructive';
    default: return 'secondary';
  }
}

export function taskCounts(plan: Plan | null): { total: number; done: number; failed: number; running: number } {
  const t = plan?.tasks ?? [];
  return { total: t.length, done: t.filter((x) => x.status === 'done').length, failed: t.filter((x) => x.status === 'failed' || x.status === 'parked').length, running: t.filter((x) => x.status === 'running').length };
}

export function eventLabel(e: FactoryEvent): { actor: string; title: string; detail?: string } {
  const d = e.data;
  switch (e.type) {
    case 'run.created': return { actor: 'Factory', title: 'created the run', detail: String(d.branch ?? '') };
    case 'stage.started': return { actor: 'Factory', title: `started ${d.stage}` };
    case 'stage.completed': return { actor: 'Factory', title: `finished ${d.stage}` };
    case 'task.started': return { actor: 'Factory', title: `started task ${d.taskId}`, detail: String(d.title ?? '') };
    case 'task.done': return { actor: 'Factory', title: `completed task ${d.taskId}`, detail: d.commit ? `commit ${String(d.commit).slice(0, 8)}` : undefined };
    case 'task.failed': return { actor: 'Factory', title: `could not complete task ${d.taskId}`, detail: String(d.reason ?? '') };
    case 'verify.result': return { actor: 'Factory', title: `verified ${d.taskId}: ${d.passed ? 'passed' : 'failed'}`, detail: d.tests ? `${d.tests.passed} passed, ${d.tests.failed} failed` : undefined };
    case 'assumption': return { actor: 'Factory', title: 'recorded an assumption', detail: String(d.what ?? '') };
    case 'ticket.created': return { actor: 'Factory', title: 'raised a ticket', detail: String(d.title ?? '') };
    case 'escalation.raised': return { actor: 'Factory', title: 'asked for help', detail: String(d.reason ?? '') };
    case 'llm.rate_limited': return { actor: 'Factory', title: 'waiting out a rate limit', detail: d.waitMs ? `${Math.round(Number(d.waitMs) / 1000)}s on ${d.model}` : String(d.model ?? '') };
    case 'llm.failover': return { actor: 'Factory', title: 'switched model automatically', detail: `${d.from} -> ${d.to}` };
    case 'human_input': return { actor: 'Operator', title: String(d.kind ?? 'input').replace(/_/g, ' '), detail: String(d.detail ?? d.text ?? '') };
    case 'change.queued': return { actor: 'Operator', title: 'change request queued', detail: String(d.text ?? '') };
    case 'run.completed': return { actor: 'Factory', title: `run ${d.status}` };
    case 'run.failed': return { actor: 'Factory', title: 'run failed', detail: String(d.error ?? '') };
    default: return { actor: 'Factory', title: e.type };
  }
}
