import { VerifyResultSchema, type Conventions, type VerifyResult } from '../schemas';
import { spanOf } from '../observability/spanOf';
import { doneTaskIds, loadHiddenFiles, redactHidden, withHiddenTests, type HiddenFile } from './tester';
import { runCommand } from '../tools/sandbox';
import { git } from '../tools/git';
import { runDbReset } from './dbReset';
import type { StageContext } from './context';

export function parseTestCounts(output: string): { passed: number; failed: number } {
  const pick = (re: RegExp) => Number(output.match(re)?.[1] ?? 0);
  // jest: "Tests: 1 failed, 4 passed, 5 total"
  if (/^\s*Tests:\s/m.test(output)) return { passed: pick(/Tests:[^\n]*?(\d+)\s+passed/i), failed: pick(/Tests:[^\n]*?(\d+)\s+failed/i) };
  // vitest: "Tests  2 failed | 5 passed (7)"
  const vitestFailed = pick(/Tests?\s+(\d+)\s+failed/i), vitestPassed = pick(/(\d+)\s+passed/i);
  if (vitestFailed || vitestPassed) return { passed: vitestPassed, failed: vitestFailed };
  // node:test: "# pass 3" (tap) or "ℹ pass 3" (spec reporter, Node >= 20)
  return { passed: pick(/^[#ℹ]\s*pass\s+(\d+)/im), failed: pick(/^[#ℹ]\s*fail\s+(\d+)/im) };
}

/** Test files by path: a tests folder, or a .test/.spec file. */
export const isTestFile = (f: string): boolean => /(^|\/)(__tests__|tests?|e2e)\/.+\.[cm]?[jt]sx?$|\.(test|spec)\.[cm]?[jt]sx?$/i.test(f.replace(/\\/g, '/'));
/** The project's own test command, limited to some files. yarn takes them directly; npm and pnpm need "--". */
export const scopedTestCommand = (cmd: string, files: string[]): string => {
  // A pnpm workspace's own test script runs every package, and a file filter only reaches the package it belongs to. When every file sits under one workspace folder (apps/api, packages/ui), run just that package with paths relative to it.
  const pkg = /^pnpm\b/.test(cmd) ? files.map((f) => f.replace(/\\/g, '/').match(/^((?:apps|packages|services|libs)\/[^/]+)\/(.+)$/)) : [];
  if (pkg.length && pkg.every((m) => m && m[1] === pkg[0]![1])) return `pnpm --filter "./${pkg[0]![1]}" test -- ${pkg.map((m) => `"${m![2]}"`).join(' ')}`;
  const args = files.map((f) => `"${f}"`).join(' '); return /^yarn\b/.test(cmd) ? `${cmd} ${args}` : `${cmd} -- ${args}`;
};
/** Test files a task added or modified since it started: a task that edits its own test must see it run. Git reports paths with forward slashes. */
export async function addedTestFiles(cwd: string, since: string): Promise<string[]> {
  const out = await git(cwd, ['diff', '--name-only', '--diff-filter=AM', since, 'HEAD']).catch(() => '');
  return out.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).filter(isTestFile);
}
/** Test files that existed before and were modified, renamed or deleted since `since`. Adding test files is fine. */
export async function touchedExistingTests(cwd: string, since: string): Promise<string[]> {
  const out = await git(cwd, ['diff', '--name-status', '--diff-filter=MDR', since, 'HEAD']).catch(() => '');
  const files: string[] = [];
  for (const line of out.split(/\r?\n/)) { const [status, ...paths] = line.split('\t'); if (status && paths.length) files.push(paths[0]!); } // for a rename, the old path is the one that was touched
  return files.filter(isTestFile);
}
/** A task's own check judges only the tests it added (plus its hidden ones). The whole suite runs once, in the final check. */
export interface VerifyScope { since: string; files?: string[] }

/** Files named by located TypeScript errors ("a/b.ts(3,4): error TS2322" or "a/b.ts:3:4 - error TS2322"), and whether the output holds any TS error at all. */
export function typecheckErrors(output: string): { any: boolean; files: string[] } {
  const files = new Set<string>(); let any = false;
  for (const line of output.split(/\r?\n/)) {
    if (!/\berror TS\d+/.test(line)) continue;
    any = true;
    const m = line.match(/([^\s():]+\.[A-Za-z]+)(?:\(\d+,\d+\)|:\d+:\d+)/);
    if (m) files.add(m[1]!.replace(/\\/g, '/').replace(/^(\.{1,2}\/)+/, ''));
  }
  return { any, files: [...files] };
}
/** Files a task changed since it started: committed, edited or new. */
export async function changedFiles(cwd: string, since: string): Promise<string[]> {
  const a = await git(cwd, ['diff', '--name-only', since]).catch(() => '');
  const b = await git(cwd, ['ls-files', '--others', '--exclude-standard']).catch(() => '');
  return [...new Set(`${a}\n${b}`.split(/\r?\n/).map((x) => x.trim().replace(/\\/g, '/')).filter(Boolean))];
}
/** A failing typecheck that blames only files the task did not change (tsconfig, other packages, older code) is not this task's failure. The final check still runs it whole. */
export const typecheckBlamesTask = (full: string, changed: string[]): boolean => {
  const { any, files } = typecheckErrors(full);
  if (!any) return true; // not recognisable as TypeScript errors: keep it a failure
  return files.some((f) => changed.some((c) => c === f || c.endsWith('/' + f)));
};

/** A test run that never ran a test because of its environment: no file matched the scoped path, or the database refused the connection. Real failures print counts, so they never match. */
export function testsCouldNotRun(output: string): boolean {
  const c = parseTestCounts(output);
  if (c.passed || c.failed) return false;
  return /No test files found|PostgresError|password authentication failed|ECONNREFUSED|database "[^"]*" does not exist/i.test(output);
}

const STEPS: Array<['typecheck' | 'lint' | 'test' | 'build', string]> = [['typecheck', 'typecheck'], ['lint', 'lint'], ['test', 'tests'], ['build', 'build']];

export function runVerify(ctx: StageContext, taskId: string, conventions: Conventions, hidden?: HiddenFile[], scope?: VerifyScope): Promise<VerifyResult> {
  return spanOf(ctx, 'verify', 'verify', { taskId }, async (h) => { const r = await verifyInner(ctx, taskId, conventions, hidden, scope); h.set({ passed: r.passed, verified: r.verified, testsPassed: r.tests.passed, testsFailed: r.tests.failed }); return r; });
}

async function verifyInner(ctx: StageContext, taskId: string, conventions: Conventions, hiddenIn?: HiddenFile[], scope?: VerifyScope): Promise<VerifyResult> {
  // Final and merged checks run every finished task's hidden tests; a task's own check runs the ones it was given.
  const whole = taskId === 'final' || taskId.endsWith('-merged');
  const hidden = hiddenIn ?? (ctx.config.get().limits.hiddenTests && whole ? loadHiddenFiles(ctx, doneTaskIds(ctx, taskId.endsWith('-merged') ? [taskId.slice(0, -7)] : [])) : []);
  return withHiddenTests(ctx.workdir, hidden, () => verifySteps(ctx, taskId, conventions, hidden, whole ? undefined : scope));
}

async function verifySteps(ctx: StageContext, taskId: string, conventions: Conventions, hidden: HiddenFile[], scope?: VerifyScope): Promise<VerifyResult> {
  const timeout = ctx.config.get().limits.commandTimeoutSec;
  const steps: VerifyResult['steps'] = []; const notVerified: string[] = [];
  let tests = { passed: 0, failed: 0 };
  const db = await runDbReset(ctx.workdir, conventions, ctx.env, timeout); // only when the project environment has a database url
  if (db.ran) for (const s of db.steps) steps.push({ name: 'database reset', command: s.command, ok: s.ok, output: s.output });
  for (const [key, label] of STEPS) {
    let cmd = conventions.commands[key];
    if (!cmd) { notVerified.push(`${label}: no command configured`); continue; }
    if (key === 'test' && scope) {
      const files = [...new Set([...(await addedTestFiles(ctx.workdir, scope.since)), ...hidden.map((x) => x.path)])];
      if (files.length === 0) { notVerified.push('tests: this task added no test files, so nothing was run for it (the full suite runs once at the end)'); continue; }
      cmd = scopedTestCommand(cmd, files);
    }
    const r = await spanOf(ctx, 'check', label, { command: cmd }, async (h) => { const x = await runCommand(ctx.workdir, cmd, timeout, 3500, ctx.env); h.set({ ok: x.ok, outputBlob: h.blob(x.output) }); return x; });
    if (key === 'typecheck' && !r.ok && scope && !typecheckBlamesTask(r.full, [...(await changedFiles(ctx.workdir, scope.since)), ...(scope.files ?? [])])) {
      notVerified.push('typecheck: it fails, but none of the errors are in files this task changed, so it is not held against the task (the final check runs it whole)'); continue;
    }
    if (key === 'test' && !r.ok && testsCouldNotRun(r.full)) {
      notVerified.push(scope ? 'tests: they could not run here (no test files matched, or the database is unreachable), so they are not held against the task (the full suite runs once at the end)' : 'tests: the suite could not run here (the database is unreachable or no test files matched), so it is reported as not verified, not as a failure'); continue;
    }
    steps.push({ name: label, command: cmd, ok: r.ok, output: key === 'test' ? redactHidden(r.output, hidden) : r.output });
    if (key === 'test') tests = parseTestCounts(r.full);
  }
  const result = VerifyResultSchema.parse({ taskId, passed: steps.every((s) => s.ok), steps, notVerified, verified: steps.some((s) => s.name === 'tests'), tests });
  ctx.artifacts.write(ctx.runId, `verify/${taskId}.json`, result);
  ctx.bus.emit(ctx.runId, 'verify.result', { taskId, passed: result.passed, tests: result.tests, notVerified, hiddenFiles: hidden.length });
  return result;
}
