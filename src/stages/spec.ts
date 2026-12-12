import { SpecSchema, type Conventions, type Spec } from '../schemas';
import { handoffOf } from '../observability/spanOf';
import type { StageContext } from './context';

const SYSTEM = 'You are a product-minded engineer. Turn a one-line requirement into a precise spec. Do not invent requirements; when something is unclear, state an assumption (what, why, alternative, how to reverse) and choose the safest reversible option.';

export async function runSpec(ctx: StageContext, conventions: Conventions, repomap: string): Promise<Spec> {
  ctx.bus.emit(ctx.runId, 'stage.started', { stage: 'spec' });
  const prompt = `Requirement: ${ctx.requirement}\n\nProject standards:\n${conventions.standardsSummary || '(none found)'}\nStack: ${conventions.stack.join(', ') || 'unknown'}\n\nRepo map:\n${repomap.slice(0, 3000)}\n\nProduce: goal, userStories, acceptanceCriteria (testable), outOfScope, assumptions.`;
  const { data: spec } = await ctx.llm.object('planner', { label: 'spec', system: SYSTEM, prompt, schema: SpecSchema });
  ctx.artifacts.write(ctx.runId, 'spec.json', spec);
  ctx.artifacts.write(ctx.runId, 'spec.md', `# Spec\n\n**Goal:** ${spec.goal}\n\n## Acceptance criteria\n${spec.acceptanceCriteria.map((a) => `- ${a}`).join('\n')}\n\n## Out of scope\n${spec.outOfScope.map((a) => `- ${a}`).join('\n') || '- none'}\n`);
  handoffOf(ctx, { from: 'spec', to: 'planner', kind: 'spec', summary: spec.goal.slice(0, 160), content: JSON.stringify(spec, null, 2) });
  for (const a of spec.assumptions) { ctx.store.addAssumption(ctx.runId, a); ctx.bus.emit(ctx.runId, 'assumption', { ...a }); }
  ctx.bus.emit(ctx.runId, 'stage.completed', { stage: 'spec', criteria: spec.acceptanceCriteria.length });
  return spec;
}
