import { handoffOf } from '../observability/spanOf';
import { PlanSchema, type Conventions, type Plan, type Spec, type Task } from '../schemas';
import type { StageContext } from './context';
import { designContext } from '../skills';
import { designBudgetChars, skillsOf } from './design';

export const MAX_TASKS = 12;

export function validatePlan(plan: Plan): string | undefined {
  if (!plan.tasks.length) return 'Plan has no tasks';
  if (plan.tasks.length > MAX_TASKS) return `Plan has too many tasks (${plan.tasks.length} > ${MAX_TASKS}); merge small tasks`;
  const ids = new Set<string>();
  for (const t of plan.tasks) { if (ids.has(t.id)) return `Duplicate task id "${t.id}"`; ids.add(t.id); }
  for (const t of plan.tasks) for (const d of t.dependsOn) if (!ids.has(d)) return `Task "${t.id}" depends on unknown task "${d}"`;
  const state = new Map<string, 0 | 1 | 2>();
  const byId = new Map(plan.tasks.map((t) => [t.id, t]));
  const visit = (id: string): boolean => {
    if (state.get(id) === 2) return false;
    if (state.get(id) === 1) return true;
    state.set(id, 1);
    for (const d of byId.get(id)!.dependsOn) if (visit(d)) return true;
    state.set(id, 2); return false;
  };
  for (const t of plan.tasks) if (visit(t.id)) return 'Plan has a dependency cycle';
  return undefined;
}

export function orderTasks(plan: Plan): Task[] {
  const done = new Set<string>(); const out: Task[] = []; const left = [...plan.tasks];
  while (left.length) {
    const i = left.findIndex((t) => t.dependsOn.every((d) => done.has(d)));
    const [t] = left.splice(i < 0 ? 0 : i, 1);
    out.push(t); done.add(t.id);
  }
  return out;
}

export function nextRunnable(plan: Plan): Task | undefined {
  const status = new Map(plan.tasks.map((t) => [t.id, t.status]));
  return orderTasks(plan).find((t) => t.status === 'pending' && t.dependsOn.every((d) => status.get(d) === 'done'));
}

const SYSTEM = 'You are a senior software planner. Break work into small, independently testable tasks that follow the project conventions. Be concrete: name real files from the repo map.\n\nRules the build loop depends on:\n- Every task must change at least one file (code or test). No baseline or verification-only tasks, and never a task that only runs tests: running the tests is done automatically after every task.\n- Every task must leave the whole test suite passing. Never add a test that is expected to fail; put a feature and its test in the same task.\n- Prefer the fewest tasks that cover the work (one task for a small change).';

export async function runPlan(ctx: StageContext, spec: Spec, conventions: Conventions, repomap: string): Promise<Plan> {
  ctx.bus.emit(ctx.runId, 'stage.started', { stage: 'plan' });
  const design = conventions.packs.includes('standards') ? designContext(skillsOf(ctx), { role: 'planner', text: '', budgetChars: designBudgetChars(ctx) }) : '';
  const base = `Spec:\n${JSON.stringify(spec)}\n\nConventions: test=${conventions.commands.test ?? 'none'} lint=${conventions.commands.lint ?? 'none'} typecheck=${conventions.commands.typecheck ?? 'none'}\n${conventions.standardsSummary}\n\nRepo map:\n${repomap.slice(0, 4000)}\n\nProduce at most ${MAX_TASKS} tasks. Each task: id (t1, t2...), title, description, files likely touched, dependsOn (task ids), test (the test to add or update), acceptance (how to check it is done). Order so dependencies come first.`;
  const prompt0 = design ? `${base}\n\nDesign guidance for UI tasks:\n${design}` : base;
  let error: string | undefined; let plan: Plan | undefined;
  for (let i = 0; i < 2; i++) {
    const r = await ctx.llm.object('planner', { label: 'plan', system: SYSTEM, prompt: error ? `${prompt0}\n\nYour previous plan was rejected: ${error}. Fix it.` : prompt0, schema: PlanSchema });
    plan = { tasks: r.data.tasks.map((t) => ({ ...t, status: 'pending' as const })) };
    error = validatePlan(plan);
    if (!error) break;
  }
  if (error || !plan) throw new Error(`Planner could not produce a valid plan: ${error}`);
  ctx.artifacts.write(ctx.runId, 'plan.json', plan);
  handoffOf(ctx, { from: 'planner', to: 'builder', kind: 'plan', summary: `${plan.tasks.length} tasks: ${plan.tasks.map((t) => t.id).join(', ')}`.slice(0, 160), content: JSON.stringify(plan, null, 2) });
  ctx.bus.emit(ctx.runId, 'stage.completed', { stage: 'plan', tasks: plan.tasks.length });
  return plan;
}
