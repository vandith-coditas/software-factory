import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Conventions, Task, VerifyResult } from '../schemas';
import { headSha } from '../tools/git';
import { sha, trimOutput } from '../util/text';
import { handoffOf, spanOf } from '../observability/spanOf';
import { emitPhase } from '../board/events';
import { buildTask } from './build';
import { isUiTask } from '../skills';
import { touchedExistingTests } from './verify';
import type { StageContext } from './context';
import { ensureHiddenTests } from './tester';
import { runVerify } from './verify';

export interface TaskOutcome { status: 'done' | 'failed'; attempts: number; commit?: string; verify?: VerifyResult; reason?: string; tokens: number }

// Timings differ between identical failures; strip them so no-progress detection compares real content.
const stable = (s: string) => s.replace(/\d+(\.\d+)?\s*ms\b/g, '<t>').replace(/duration_ms\s+[\d.]+/g, 'duration_ms <t>');
const failureText = (v: VerifyResult) => v.steps.filter((s) => !s.ok).map((s) => `${s.name} (${s.command}) failed:\n${s.output}`).join('\n\n');

export async function executeTask(ctx: StageContext, task: Task, conventions: Conventions, repomap: string): Promise<TaskOutcome> {
  const limits = ctx.config.get().limits;
  let exhaustedOnce = false, warned = false, exceeded = false, touchedNote = '';
  // UI tasks carry design context, so they get a larger soft budget.
  const budget = isUiTask(task, conventions) ? limits.maxUiTaskTokens : limits.maxTaskTokens;
  const hitLimit = () => (exhaustedOnce ? ' (builder hit its step limit)' : '');
  const startSha = await headSha(ctx.workdir);
  const hidden = await ensureHiddenTests(ctx, task, conventions);
  let feedback: string | undefined, lastSig = '', tokens = 0, lastCommit: string | undefined, verify: VerifyResult | undefined;
  const attemptOnce = (attempt: number): Promise<TaskOutcome | undefined> => spanOf(ctx, 'attempt', `attempt-${attempt}`, { n: attempt, taskId: task.id }, async (h) => {
      h.set({ attempt });
      ctx.bus.emit(ctx.runId, 'task.attempt', { taskId: task.id, attempt });
      emitPhase(ctx.bus, ctx.runId, task.id, attempt === 1 ? 'building' : 'fixing', attempt, 'builder');
      const b = await buildTask(ctx, task, conventions, repomap, feedback, attempt, tokens > budget);
      if (b.exhausted) exhaustedOnce = true;
      tokens += b.usage.inputTokens + b.usage.outputTokens;
      lastCommit = b.commit ?? lastCommit;
      const touched = ctx.config.get().gates.disabled.includes('existing-tests-untouched') ? [] : await touchedExistingTests(ctx.workdir, startSha);
      if (touched.length) { // existing tests stay as they are: send the builder back before spending a verify run
        const list = touched.slice(0, 8).join(', ');
        touchedNote = ` (it kept changing existing test files: ${list})`;
        feedback = `You changed or removed existing test files (${list}). Existing test files must stay exactly as they were. Restore them with: git checkout ${startSha} -- <file>, and put tests for the new behaviour in new test files.`;
        ctx.bus.emit(ctx.runId, 'task.existing_tests_touched', { taskId: task.id, files: touched });
        return undefined;
      }
      emitPhase(ctx.bus, ctx.runId, task.id, 'verifying', attempt, 'tester');
      verify = await runVerify(ctx, task.id, conventions, hidden, { since: startSha, files: task.files });
      if (verify.passed && lastCommit) {
        // Green checks are not proof the work exists: a builder can add a little and stop. For the first two attempts, a file the task names that is still missing sends it back.
        const absent = task.files.filter((f) => !existsSync(join(ctx.workdir, f)));
        if (absent.length && attempt <= 2) { feedback = `The checks pass, but the task is not finished: these files it names do not exist yet and must be created or changed as the task says: ${absent.join(', ')}. Write them now.`; lastSig = ''; return undefined; }
        return { status: 'done', attempts: attempt, commit: lastCommit, verify, tokens };
      }
      if (verify.passed) { // passing without a single change means nothing was built
        const sig = sha('no-change' + (await headSha(ctx.workdir)));
        // The files the task names are already in the repo and the checks are green: the work was done earlier (common for fix-up tasks). Finish it, with a note, instead of blocking the queue.
        // If any named file does not exist, nothing was built: keep going with a sharper instruction until the retry limit.
        const missing = task.files.filter((f) => !existsSync(join(ctx.workdir, f)));
        if (sig === lastSig && missing.length === 0) return { status: 'done', attempts: attempt, verify, reason: 'already satisfied: no changes were needed and the checks pass', tokens };
        lastSig = sig;
        feedback = (b.exhausted ? 'You ran out of steps before writing anything. Stop reading. Read at most three files, then write the code directly with write_file.\n\n' : '') + 'You made no file changes, so the task is not done. Implement the task by editing or creating files.' + (missing.length ? ` These files do not exist yet and must be created: ${missing.join(', ')}.` : '');
        return undefined;
      }
      // The budget is soft and tokens never fail a task: passing it warns, passing twice it warns again (visible on the board). Runaways are still caught by the retry limit and the no-progress check.
      if (tokens > budget && !warned) { warned = true; ctx.bus.emit(ctx.runId, 'task.budget_warning', { taskId: task.id, tokens, budget }); }
      if (tokens > budget * 2 && !exceeded) { exceeded = true; ctx.bus.emit(ctx.runId, 'task.budget_exceeded', { taskId: task.id, tokens, budget }); }
      const failure = failureText(verify);
      const sig = sha(stable(failure) + (await headSha(ctx.workdir)));
      if (sig === lastSig) return { status: 'failed', attempts: attempt, commit: lastCommit, verify, reason: `no progress: same failure and no change to the code${hitLimit()}`, tokens };
      lastSig = sig;
      const hiddenNote = hidden.length && verify.steps.some((x) => x.name === 'tests' && !x.ok) ? 'The test run includes independent tests written from the ticket by a separate tester. You cannot see or change them: fix the behaviour the ticket describes, not the tests.\n\n' : '';
      feedback = (b.exhausted ? 'You ran out of steps before finishing. Read fewer files, write the code directly, then stop.\n\n' : '') + hiddenNote + trimOutput(failure, 2500);
      handoffOf(ctx, { from: 'verify', to: 'builder', kind: 'feedback', summary: (feedback.split('\n').find((l) => l.trim()) ?? 'verification failed').slice(0, 160), taskId: task.id, content: feedback });
      return undefined;
  });
  for (let attempt = 1; attempt <= limits.maxBuildRetries + 1; attempt++) {
    const out = await attemptOnce(attempt);
    if (out) return out;
  }
  return { status: 'failed', attempts: limits.maxBuildRetries + 1, commit: lastCommit, verify, reason: `still failing after ${limits.maxBuildRetries + 1} attempts${hitLimit()}${touchedNote}`, tokens };
}
