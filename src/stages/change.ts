import { z } from 'zod';
import { SpecSchema, TaskSchema, type Conventions, type Plan, type Spec } from '../schemas';
import type { StageContext } from './context';
import { MAX_TASKS, validatePlan } from './plan';

export const DeltaSchema = z.object({
  spec: SpecSchema, added: z.array(TaskSchema), changed: z.array(TaskSchema), removed: z.array(z.string()),
});
export type Delta = z.infer<typeof DeltaSchema>;

export function applyDelta(plan: Plan, delta: Pick<Delta, 'added' | 'changed' | 'removed'>): Plan {
  const removed = new Set(delta.removed);
  const changed = new Map(delta.changed.map((t) => [t.id, t]));
  const kept = plan.tasks.filter((t) => !removed.has(t.id)).map((t) => (changed.has(t.id) ? { ...changed.get(t.id)!, status: 'pending' as const, commit: undefined, note: undefined } : t));
  const known = new Set(kept.map((t) => t.id));
  const extra = [...delta.changed.filter((t) => !known.has(t.id)), ...delta.added].map((t) => ({ ...t, status: 'pending' as const }));
  const tasks = [...kept, ...extra].map((t) => ({ ...t, dependsOn: t.dependsOn.filter((d) => !removed.has(d)) }));
  return { tasks };
}

export async function runChange(ctx: StageContext, text: string, spec: Spec, plan: Plan, conventions: Conventions, repomap: string): Promise<{ spec: Spec; plan: Plan }> {
  ctx.bus.emit(ctx.runId, 'stage.started', { stage: 'change' });
  const summary = plan.tasks.map((t) => `${t.id} [${t.status}] ${t.title}`).join('\n');
  const prompt = `A change request arrived for work in progress.\nChange request: ${text}\n\nCurrent spec:\n${JSON.stringify(spec)}\n\nCurrent plan:\n${summary}\n\nStandards:\n${conventions.standardsSummary}\nRepo map:\n${repomap.slice(0, 2500)}\n\nReturn the updated spec and ONLY the delta to the plan: tasks to add, tasks to change (full task with the same id), and ids to remove. Keep finished tasks untouched unless the change invalidates them. At most ${MAX_TASKS} tasks in total.`;
  let error: string | undefined; let result: { spec: Spec; plan: Plan } | undefined;
  for (let i = 0; i < 2; i++) {
    const r = await ctx.llm.object('planner', { label: 'change', system: 'You update a software plan for a change request with the smallest possible delta.', prompt: error ? `${prompt}\n\nYour previous delta was rejected: ${error}` : prompt, schema: DeltaSchema });
    const next = applyDelta(plan, r.data);
    error = validatePlan(next);
    if (!error) { result = { spec: r.data.spec, plan: next }; break; }
  }
  if (!result) throw new Error(`Change request produced an invalid plan: ${error}`);
  ctx.artifacts.write(ctx.runId, 'spec.json', result.spec);
  ctx.artifacts.write(ctx.runId, 'plan.json', result.plan);
  ctx.bus.emit(ctx.runId, 'stage.completed', { stage: 'change', pending: result.plan.tasks.filter((t) => t.status === 'pending').length });
  return result;
}
