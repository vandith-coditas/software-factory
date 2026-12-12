import { handoffOf } from '../observability/spanOf';
import { z } from 'zod';
import { buildGates } from '../packs';
import { ReviewSchema, type Conventions, type Review } from '../schemas';
import { changedFiles, diffText } from '../tools/git';
import type { StageContext } from './context';
import { chunkDiff } from './diffChunks';
import { designContext } from '../skills';
import { designBudgetChars, skillsOf } from './design';

const Findings = z.object({ findings: z.array(z.object({ severity: z.enum(['info', 'warn', 'blocker']), file: z.string().optional(), message: z.string() })) });

export async function runReview(ctx: StageContext, conventions: Conventions, baseSha: string): Promise<Review> {
  ctx.bus.emit(ctx.runId, 'stage.started', { stage: 'review' });
  const limits = ctx.config.get();
  const changed = await changedFiles(ctx.workdir, baseSha);
  const gates = buildGates(conventions, limits.gates.disabled);
  const results = [];
  for (const g of gates) results.push(await g.run({ workdir: ctx.workdir, changed, conventions, timeoutSec: limits.limits.commandTimeoutSec, baseSha }));
  const blocked = results.some((g) => g.blocking && !g.passed);
  const findings: Review['findings'] = [];
  if (!blocked) {
    const { chunks, omitted } = chunkDiff(await diffText(ctx.workdir, baseSha), limits.limits.reviewDiffChars, limits.limits.reviewMaxChunks);
    const part = (i: number) => (chunks.length > 1 ? ` (part ${i + 1} of ${chunks.length})` : '');
    if (omitted.length) {
      findings.push({ kind: 'code', severity: 'info', message: `Not reviewed: diff too large (${omitted.length} files): ${omitted.join(', ').slice(0, 400)}` });
      ctx.bus.emit(ctx.runId, 'review.diff_truncated', { files: omitted.length });
    }
    const assumptions = ctx.store.listAssumptions(ctx.runId).map((a) => `- ${a.what} (${a.why})`).join('\n') || 'none';
    for (const kind of ['code', 'security'] as const) {
      const focus = kind === 'code' ? 'correctness, readability, tests that really test the behaviour, and adherence to the project standards' : 'security: injection, auth mistakes, secrets, unsafe input handling, dependency risks';
      for (const [i, diff] of chunks.entries()) {
        const r = await ctx.llm.object('reviewer', {
          label: `review.${kind}`, system: 'You are a strict reviewer. Report only real problems visible in the diff. Judge only what this change adds or modifies (lines starting with + in the diff). Unchanged lines shown as context, and anything outside the diff, are out of scope: never report problems that were already in the code before this change. Use severity blocker only for defects that must be fixed before merge. Return an empty list if the change is fine.',
          prompt: `Review this diff for ${focus}.\nProject standards:\n${conventions.standardsSummary || '(none)'}\nAssumptions made by the factory (check they are reasonable):\n${assumptions}\n\nDiff${part(i)}:\n${diff}`,
          schema: Findings,
        });
        findings.push(...r.data.findings.map((f) => ({ ...f, kind })));
      }
    }
    // A third pass checks the diff against the written rules, one by one: the repo's own standards, .factory/rules.md and the pack rules.
    const uiChanged = conventions.packs.includes('standards') && changed.some((f) => /\.(tsx|jsx|css|scss|html|vue|svelte)$/i.test(f));
    const design = uiChanged ? designContext(skillsOf(ctx), { role: 'reviewer', text: chunks.join('\n').slice(0, 30000), budgetChars: designBudgetChars(ctx) }) : '';
    const rules = [conventions.standardsSummary, ctx.knowledge.repoRules(4000), ctx.knowledge.packRules(conventions.packs)].filter(Boolean).join('\n\n').slice(0, 9000)
      + (design ? `\n\nDesign rules for the UI files in this change (Sunset, craft and UX guidance):\n${design}` : '');
    if (rules) {
      try {
        for (const [i, diff] of chunks.entries()) {
          const r = await ctx.llm.object('reviewer', {
            label: 'review.standards', system: 'You audit a diff against written rules. Report only a clear violation of a specific rule, and name that rule in the message. Judge only what this change adds or modifies (lines starting with + in the diff). Unchanged lines shown as context, and anything outside the diff, are out of scope: never report problems that were already in the code before this change. Return an empty list if the diff follows the rules.',
            prompt: `Rules:\n${rules}\n\nDiff${part(i)}:\n${diff}`, schema: Findings,
          });
          // Rule audits by a small model are advisory: a finding warns, it does not fail the run.
          findings.push(...r.data.findings.map((f) => ({ ...f, severity: f.severity === 'blocker' ? ('warn' as const) : f.severity, kind: 'standards' as const })));
        }
      } catch (e) {
        // An advisory pass must never take the whole review down with it: record that it was skipped and why.
        ctx.bus.emit(ctx.runId, 'review.standards_skipped', { reason: String((e as Error).message).slice(0, 200) });
      }
    }
  }
  const review = ReviewSchema.parse({ gates: results, findings, passed: !blocked && !findings.some((f) => f.severity === 'blocker') });
  ctx.artifacts.write(ctx.runId, 'review.json', review);
  handoffOf(ctx, { from: 'reviewer', to: 'fixplanner', kind: 'findings', summary: `${findings.length} findings, ${findings.filter((f) => f.severity === 'blocker').length} blockers; gates: ${results.map((g) => `${g.name}=${g.passed ? 'ok' : 'fail'}`).join(' ')}`.slice(0, 200), content: JSON.stringify(review, null, 2) });
  ctx.bus.emit(ctx.runId, 'stage.completed', { stage: 'review', passed: review.passed, failedGates: results.filter((g) => !g.passed).map((g) => g.name) });
  return review;
}
