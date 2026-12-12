import { handoffOf } from '../observability/spanOf';
import { z } from 'zod';
import type { Plan, Review, Task } from '../schemas';
import type { StageContext } from './context';

const MAX_FINDINGS = 8;

const FixPlan = z.object({
  tasks: z.array(z.object({
    title: z.string(), description: z.string(), files: z.array(z.string()).default([]),
    test: z.string().default(''), acceptance: z.string(),
  })),
  skipped: z.array(z.object({ finding: z.string(), reason: z.string() })).default([]),
});

/**
 * Turn the reviewers' warnings and blockers into build tasks. One planner call both writes the tasks and drops the
 * findings nobody can act on (a truncated diff, "cannot confirm", a style opinion). `info` findings never start work.
 */
/** The first review-fix round that has not run yet. A resumed run already has the tasks of earlier rounds in its plan; planning that round again would reuse their ids. */
export function nextReviewFixRound(plan: Plan): number {
  const rounds = plan.tasks.map((t) => /^rf(\d+)-/.exec(t.id)).filter((m): m is RegExpExecArray => Boolean(m)).map((m) => Number(m[1]));
  return Math.max(0, ...rounds) + 1;
}

export async function planReviewFixes(ctx: StageContext, review: Review, plan: Plan, round: number): Promise<{ tasks: Task[]; skipped: { finding: string; reason: string }[] }> {
  const open = review.findings.filter((f) => f.severity !== 'info').slice(0, MAX_FINDINGS);
  if (!open.length) return { tasks: [], skipped: [] };
  const list = open.map((f, i) => `${i + 1}. [${f.severity}] [${f.kind}] ${f.file ?? '(no file)'}: ${f.message}`).join('\n');
  const existing = plan.tasks.map((t) => `- ${t.id}: ${t.title} (${t.files.join(', ') || 'no files listed'})`).join('\n');
  const r = await ctx.llm.object('planner', {
    label: 'review.fixplan',
    system: 'You turn code review findings into small build tasks. Write a task only for a finding that names a concrete change to the code in this repository. Put a finding in "skipped" with a reason when it cannot be acted on: the reviewer could not see the code, it asks to confirm something, it is a style opinion, or it needs a decision from a person. Each task must be small, name the files to change, and say how a test shows it is fixed.',
    prompt: `Requirement:\n${ctx.requirement}\n\nTasks already built:\n${existing}\n\nReview findings:\n${list}\n\nReturn tasks for the actionable findings and list the rest under skipped.`,
    schema: FixPlan,
  });
  const fallbackTest = [...plan.tasks].reverse().find((t) => t.test)?.test ?? '';
  const tasks: Task[] = r.data.tasks.slice(0, MAX_FINDINGS).map((t, i) => ({
    id: `rf${round}-${i + 1}`, title: t.title, description: t.description, files: t.files, dependsOn: [],
    test: t.test || fallbackTest, acceptance: t.acceptance, status: 'pending',
  }));
  handoffOf(ctx, { from: 'fixplanner', to: 'builder', kind: 'review-fix', summary: `Round ${round}: ${tasks.length} fix tasks, ${r.data.skipped.length} skipped`, content: JSON.stringify({ tasks, skipped: r.data.skipped }, null, 2) });
  ctx.bus.emit(ctx.runId, 'review.fix_planned', { round, tasks: tasks.length, skipped: r.data.skipped.map((s) => s.finding.slice(0, 160)) });
  return { tasks, skipped: r.data.skipped };
}
