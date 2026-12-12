import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../src/config/service';
import { Store } from '../src/store/store';
import { ArtifactStore } from '../src/store/artifacts';
import { EventBus, Meter } from '../src/events/bus';
import { RateLimiter } from '../src/llm/limiter';
import { FakeBackend } from '../src/llm/fake';
import { CapabilityStore } from '../src/llm/caps';
import { Router } from '../src/llm/router';
import { Knowledge } from '../src/knowledge/knowledge';
import { git } from '../src/tools/git';
import { parseTestCounts, addedTestFiles, testsCouldNotRun, typecheckErrors, typecheckBlamesTask, runVerify, isTestFile, scopedTestCommand, touchedExistingTests } from '../src/stages/verify';
import { existingTestsGate } from '../src/packs';
import { executeTask } from '../src/stages/taskLoop';
import type { StageContext } from '../src/stages/context';
import type { Conventions, Task } from '../src/schemas';

let dir: string, work: string, fake: FakeBackend, ctx: StageContext;
const task: Task = { id: 't1', title: 'Add greet', description: 'Create greet()', files: ['src/greet.js'], dependsOn: [], test: 'test/greet.test.js', acceptance: 'greet works', status: 'pending' };
const conv = (cmds: Conventions['commands']): Conventions => ({ stack: [], packageManager: 'npm', commands: cmds, standardsDocs: [], standardsSummary: '', testLayout: '', packs: [], notes: [] });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tl-')); work = join(dir, 'work'); mkdirSync(work);
  writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node --test' } }));
  await git(work, ['init', '-q']); await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'init']);
  const config = new ConfigService({ dir, env: {} });
  const store = new Store(join(dir, 'f.db')); const run = store.createRun({ repo: '', requirement: 'r', workdir: work, branch: 'b' });
  fake = new FakeBackend();
  const bus = new EventBus(store);
  const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, async () => {}), caps: new CapabilityStore(), sleep: async () => {} });
  ctx = { runId: run.id, workdir: work, requirement: 'r', llm: router.for(run.id), artifacts: new ArtifactStore(dir), bus, store, config, knowledge: new Knowledge(work, '/none') };
});

const writeGood = async (req: any) => {
  await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'src/greet.js', content: 'exports.greet = (n) => `hi ${n}`;' });
  await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'test/greet.test.js', content: "const t=require('node:test');const a=require('node:assert');t('g',()=>a.equal(require('../src/greet').greet('x'),'hi x'));" });
  return 'DONE';
};
const writeBad = async (req: any) => {
  await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'test/bad.test.js', content: "require('node:test')('b',()=>{throw new Error('nope')});" });
  return 'DONE';
};

describe('parseTestCounts', () => {
  it('parses vitest, jest and node:test summaries', () => {
    expect(parseTestCounts('Tests  2 failed | 5 passed (7)')).toEqual({ passed: 5, failed: 2 });
    expect(parseTestCounts('Tests: 1 failed, 4 passed, 5 total')).toEqual({ passed: 4, failed: 1 });
    expect(parseTestCounts('# pass 3\n# fail 0')).toEqual({ passed: 3, failed: 0 });
    expect(parseTestCounts('ℹ pass 3\nℹ fail 1')).toEqual({ passed: 3, failed: 1 });
    expect(parseTestCounts('nothing here')).toEqual({ passed: 0, failed: 0 });
  });
});

describe('scoped verification', () => {
  it('recognises test files', () => {
    for (const f of ['test/a.test.js', 'src/x.spec.ts', 'apps/backend/__tests__/u.ts', 'tests/e2e/home.ts', 'src\\a\\b.test.tsx']) expect(isTestFile(f), f).toBe(true);
    for (const f of ['src/greet.js', 'src/testing-utils.ts', 'README.md', 'docs/test-plan.md']) expect(isTestFile(f), f).toBe(false);
  });
  it('builds a test command limited to the given files', () => {
    expect(scopedTestCommand('npm test', ['a/b.test.ts', 'c.test.ts'])).toBe('npm test -- "a/b.test.ts" "c.test.ts"');
    expect(scopedTestCommand('yarn test', ['a.test.ts'])).toBe('yarn test "a.test.ts"');
    expect(scopedTestCommand('pnpm test', ['apps/api/test/plan.test.ts'])).toBe('pnpm --filter "./apps/api" test -- "test/plan.test.ts"');
    expect(scopedTestCommand('pnpm test', ['apps/web/src/A.test.tsx', 'apps/api/test/b.test.ts'])).toBe('pnpm test -- "apps/web/src/A.test.tsx" "apps/api/test/b.test.ts"');
  });
  it('a task is judged by its own new tests, not by tests that were already failing', async () => {
    mkdirSync(join(work, 'test'), { recursive: true });
    writeFileSync(join(work, 'test/old.test.js'), "require('node:test')('old and broken',()=>{throw new Error('pre-existing failure')});");
    await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'old failing test']);
    fake.queueAgent(writeGood);
    const out = await executeTask(ctx, task, conv({ test: 'npm test' }), 'map');
    expect(out.status).toBe('done');
    expect(out.verify?.tests.failed).toBe(0);
  });
  it('a test file the task modified is run too, not only ones it added', async () => {
    mkdirSync(join(work, 'test'), { recursive: true }); writeFileSync(join(work, 'test/mine.test.js'), '// v1');
    await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'mine']);
    const since = (await git(work, ['rev-parse', 'HEAD'])).trim();
    writeFileSync(join(work, 'test/mine.test.js'), '// v2'); writeFileSync(join(work, 'test/new.test.js'), 'x');
    await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'edit']);
    expect((await addedTestFiles(work, since)).sort()).toEqual(['test/mine.test.js', 'test/new.test.js']);
  });
  it('a task that adds no test file is reported as not verified, not failed', async () => {
    fake.queueAgent(async (req: any) => { await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'src/greet.js', content: 'exports.greet = () => 1;' }); return 'DONE'; });
    const out = await executeTask(ctx, task, conv({ test: 'npm test' }), 'map');
    expect(out.status).toBe('done');
    expect(out.verify?.notVerified.join(' ')).toMatch(/no test files/i);
    expect(out.verify?.verified).toBe(false);
  });
});

describe('tests that cannot run here', () => {
  it('recognises an unreachable database or an unmatched path, not real failures', () => {
    expect(testsCouldNotRun('apps/api test: No test files found, exiting with code 1')).toBe(true);
    expect(testsCouldNotRun('PostgresError: password authentication failed for user "x"')).toBe(true);
    expect(testsCouldNotRun('Tests  1 failed | 2 passed (3)\nPostgresError: nope')).toBe(false);
    expect(testsCouldNotRun('AssertionError: expected 1 to be 2')).toBe(false);
  });
});

describe('scoped typecheck', () => {
  const web = "apps/web typecheck: error TS2688: Cannot find type definition file for 'x'.\napps/web typecheck: tsconfig.json:17:5 - error TS5102: Option 'baseUrl' has been removed.";
  it('reads the files that TypeScript errors name', () => {
    expect(typecheckErrors('test/plan.test.ts(45,8): error TS2769: No overload\nsrc/a.ts:3:4 - error TS2322: bad')).toEqual({ any: true, files: ['test/plan.test.ts', 'src/a.ts'] });
    expect(typecheckErrors('boom').any).toBe(false);
  });
  it('blames the task only for errors in files it changed', () => {
    expect(typecheckBlamesTask(web, ['apps/api/src/db/schema.ts'])).toBe(false);
    expect(typecheckBlamesTask('apps/api typecheck: src/db/schema.ts(4,1): error TS2304: x', ['apps/api/src/db/schema.ts'])).toBe(true);
    expect(typecheckBlamesTask('npm ERR! crashed', ['a.ts'])).toBe(true);
    // a file the task names is its responsibility even when an earlier attempt committed the mistake
    expect(typecheckBlamesTask('apps/api typecheck: test/plan.test.ts(13,32): error TS2339: x', ['apps/api/test/plan.test.ts'])).toBe(true);
  });
  it('a task passes when typecheck fails only outside its files, and fails when its own file is at fault', async () => {
    const script = (out: string) => writeFileSync(join(work, 'tc.js'), `console.error(${JSON.stringify(out)});process.exit(1)`);
    writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node --test', typecheck: 'node tc.js' } }));
    script("tsconfig.json:17:5 - error TS5102: Option 'baseUrl' has been removed.");
    await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'broken tsconfig']);
    fake.queueAgent(writeGood);
    const ok = await executeTask(ctx, task, conv({ test: 'npm test', typecheck: 'npm run typecheck' }), 'map');
    expect(ok.status).toBe('done');
    expect(ok.verify?.notVerified.join(' ')).toMatch(/typecheck: it fails/);
    const since = (await git(work, ['rev-parse', 'HEAD'])).trim();
    script('src/greet.js(1,1): error TS2322: bad'); writeFileSync(join(work, 'src/greet.js'), '// edited');
    const bad = await runVerify(ctx, 't1', conv({ typecheck: 'npm run typecheck' }), [], { since });
    expect(bad.passed).toBe(false);
  });
});

describe('existing tests stay as they are', () => {
  const commitOld = async () => {
    mkdirSync(join(work, 'test'), { recursive: true });
    writeFileSync(join(work, 'test/old.test.js'), "require('node:test')('old',()=>{});"); writeFileSync(join(work, 'test/gone.test.js'), "require('node:test')('gone',()=>{});");
    await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'old tests']);
  };
  it('reports modified and deleted test files, not added ones or source edits', async () => {
    await commitOld(); const since = (await git(work, ['rev-parse', 'HEAD'])).trim();
    writeFileSync(join(work, 'test/old.test.js'), '// edited'); await git(work, ['rm', '-q', 'test/gone.test.js']);
    writeFileSync(join(work, 'test/new.test.js'), 'x'); writeFileSync(join(work, 'src.js'), 'y');
    await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'change']);
    expect((await touchedExistingTests(work, since)).sort()).toEqual(['test/gone.test.js', 'test/old.test.js']);
  });
  it('the review gate fails when an old test was edited and passes when only new tests were added', async () => {
    await commitOld(); const since = (await git(work, ['rev-parse', 'HEAD'])).trim();
    writeFileSync(join(work, 'test/new.test.js'), 'x'); await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'add']);
    const gc = { workdir: work, changed: ['test/new.test.js'], conventions: conv({}), timeoutSec: 5, baseSha: since };
    expect((await existingTestsGate.run(gc)).passed).toBe(true);
    writeFileSync(join(work, 'test/old.test.js'), '// edited'); await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'edit']);
    const r = await existingTestsGate.run(gc);
    expect(r.passed).toBe(false); expect(r.blocking).toBe(true); expect(r.detail).toContain('test/old.test.js');
  });
  it('with the existing-tests gate switched off, editing an old test is allowed', async () => {
    await commitOld();
    ctx.config.patch({ gates: { disabled: ['existing-tests-untouched'] } } as any);
    fake.queueAgent(async (req: any) => { await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'test/old.test.js', content: "require('node:test')('old',()=>{});// tweaked" }); return writeGood(req); });
    const out = await executeTask(ctx, task, conv({ test: 'npm test' }), 'map');
    expect(out.status).toBe('done'); expect(out.attempts).toBe(1);
  });
  it('a task that edits an old test is sent back to restore it, and finishes once it does', async () => {
    await commitOld();
    fake.queueAgent(async (req: any) => { await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'test/old.test.js', content: "require('node:test')('old',()=>{});// tweaked" }); return writeGood(req); });
    fake.queueAgent(async (req: any) => { await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'test/old.test.js', content: "require('node:test')('old',()=>{});" }); return 'DONE'; });
    const out = await executeTask(ctx, task, conv({ test: 'npm test' }), 'map');
    expect(out.status).toBe('done'); expect(out.attempts).toBe(2);
    expect(fake.calls.filter((c) => c.kind === 'agent')[1].prompt).toMatch(/existing test files.*test\/old\.test\.js/s);
  });
});

describe('runVerify', () => {
  it('REVIEW FOCUS 4: with no commands it reports not verified and does not claim tests ran', async () => {
    const v = await runVerify(ctx, 't1', conv({}));
    expect(v.steps).toHaveLength(0);
    expect(v.notVerified.length).toBeGreaterThan(0);
    expect(v.tests).toEqual({ passed: 0, failed: 0 });
  });
  it('fails when a command fails and keeps trimmed output', async () => {
    const v = await runVerify(ctx, 't1', conv({ test: 'node -e "console.log(\'boom\');process.exit(1)"' }));
    expect(v.passed).toBe(false);
    expect(v.steps[0].output).toContain('boom');
  });
});

describe('executeTask', () => {
  it('builds, commits, verifies and returns done', async () => {
    fake.queueAgent(writeGood);
    const out = await executeTask(ctx, task, conv({ test: 'npm test' }), '');
    expect(out.status).toBe('done');
    expect(out.attempts).toBe(1);
    expect(out.commit).toBeTruthy();
    expect(out.verify?.tests.passed).toBeGreaterThan(0);
  });
  it('retries with failure feedback and succeeds on the second attempt', async () => {
    fake.queueAgent(writeBad); fake.queueAgent(async (req) => {
      expect(req.prompt).toContain('nope');
      await req.tools.find((t: any) => t.name === 'write_file')!.execute({ path: 'test/bad.test.js', content: "require('node:test')('b',()=>{});" });
      return 'DONE';
    });
    const out = await executeTask(ctx, task, conv({ test: 'npm test' }), '');
    expect(out.status).toBe('done');
    expect(out.attempts).toBe(2);
  });
  it('a task whose work is already in the repo finishes with a note instead of failing', async () => {
    mkdirSync(join(work, 'src'), { recursive: true }); writeFileSync(join(work, 'src/greet.js'), 'exports.greet = () => 1;');
    await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'greet already there']);
    fake.queueAgent(async () => 'DONE'); fake.queueAgent(async () => 'DONE');
    const out = await executeTask(ctx, task, conv({ test: 'node -e "process.exit(0)"' }), '');
    expect(out.status).toBe('done');
    expect(out.commit).toBeUndefined();
    expect(out.reason).toMatch(/already satisfied/i);
  });
  it('a task that passes its checks but leaves a named file missing is sent back, then finishes once the file exists', async () => {
    fake.queueAgent(async (req: any) => { await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'other.js', content: 'x' }); return 'DONE'; });
    fake.queueAgent(writeGood);
    const out = await executeTask(ctx, task, conv({ test: 'node -e "process.exit(0)"' }), '');
    expect(out.status).toBe('done');
    expect(out.attempts).toBe(2);
  });
  it('a task whose files do not exist is not finished by writing nothing, however often it is retried', async () => {
    ctx.config.patch({ limits: { maxBuildRetries: 2 } });
    for (let i = 0; i < 3; i++) fake.queueAgent(async () => 'DONE');
    const out = await executeTask(ctx, task, conv({ test: 'node -e "process.exit(0)"' }), '');
    expect(out.status).toBe('failed');
    expect(out.attempts).toBe(3);
  });
  it('going over the token budget only warns: it never fails a task by itself', async () => {
    ctx.config.patch({ limits: { maxTaskTokens: 100, maxBuildRetries: 2 } });
    fake.usage = { inputTokens: 80, outputTokens: 0 } as any;
    let n = 0;
    const flaky = async (req: any) => { n++; await req.tools.find((t: any) => t.name === 'write_file').execute({ path: `test/bad${n}.test.js`, content: `require('node:test')('b${n}',()=>{throw new Error('x${n}')});` }); return 'DONE'; };
    for (let i = 0; i < 4; i++) fake.queueAgent(flaky);
    const out = await executeTask(ctx, task, conv({ test: 'npm test' }), '');
    expect(out.status).toBe('failed');
    expect(out.attempts).toBe(3); // all retries used: 240 tokens, over twice the 100 budget, did not stop it
    expect(out.reason).not.toMatch(/token/i);
    const types = ctx.store.listEvents(ctx.runId).map((e: any) => e.type);
    expect(types.filter((t: string) => t === 'task.budget_warning')).toHaveLength(1);
    expect(types.filter((t: string) => t === 'task.budget_exceeded')).toHaveLength(1);
  }, 90000);
  it('stops on no-progress (same failure, no change) instead of burning all retries', async () => {
    fake.queueAgent(writeBad); fake.queueAgent(async () => 'DONE'); fake.queueAgent(async () => 'DONE'); fake.queueAgent(async () => 'DONE');
    const out = await executeTask(ctx, task, conv({ test: 'npm test' }), '');
    expect(out.status).toBe('failed');
    expect(out.reason).toMatch(/no progress/i);
    expect(out.attempts).toBeLessThan(4);
  });
  it('fails after the retry budget when each attempt changes but still fails', async () => {
    ctx.config.patch({ limits: { maxBuildRetries: 1 } });
    let n = 0;
    const flaky = async (req: any) => { n++; await req.tools.find((t: any) => t.name === 'write_file').execute({ path: `test/bad${n}.test.js`, content: `require('node:test')('b${n}',()=>{throw new Error('fail ${n}')});` }); return 'DONE'; };
    fake.queueAgent(flaky); fake.queueAgent(flaky); fake.queueAgent(flaky);
    const out = await executeTask(ctx, task, conv({ test: 'npm test' }), '');
    expect(out.status).toBe('failed');
    expect(out.attempts).toBe(2);
  });
  it('tells a builder that has only explored that its step budget is nearly gone', async () => {
    ctx.config.patch({ limits: { builderMaxSteps: 10, maxBuildRetries: 0 } });
    const outs: string[] = [];
    fake.queueAgent(async (req: any) => { for (let i = 0; i < 7; i++) outs.push(await req.tools.find((t: any) => t.name === 'list_dir').execute({ path: '.' })); return 'DONE'; });
    await executeTask(ctx, task, conv({ test: 'npm test' }), 'map').catch(() => undefined);
    expect(outs[5]).not.toMatch(/Step budget/);
    expect(outs[6]).toMatch(/3 of 10 steps left.*not written any file/);
  });
  it('a builder that runs out of steps without finishing is reported as such', async () => {
    ctx.config.patch({ limits: { builderMaxSteps: 1, maxBuildRetries: 0 } });
    fake.queueAgent(async (req: any) => { await writeBad(req); return 'still working on it'; }); // Fake reports steps: 1 and text is not DONE
    const out = await executeTask(ctx, task, conv({ test: 'npm test' }), 'map');
    expect(out.status).toBe('failed');
    expect(out.reason).toMatch(/step limit/);
  });
  it('step exhaustion is fed back to the next attempt', async () => {
    ctx.config.patch({ limits: { builderMaxSteps: 1, maxBuildRetries: 1 } });
    fake.queueAgent(async (req: any) => { await writeBad(req); return 'still working'; });
    fake.queueAgent(async (req: any) => {
      await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'test/bad.test.js', content: "require('node:test')('b',()=>{});" });
      return writeGood(req);
    });
    const out = await executeTask(ctx, task, conv({ test: 'npm test' }), 'map');
    expect(out.status).toBe('done');
    expect(fake.calls.filter((c) => c.kind === 'agent')[1].prompt).toMatch(/ran out of steps/i);
  });
});

describe('buildTask working directory', () => {
  it('tells the backend which repo to work in', async () => {
    let seen: string | undefined;
    fake.queueAgent(async (req: any) => { seen = req.cwd; return writeGood(req); });
    await executeTask(ctx, task, conv({ test: 'npm test' }), '');
    expect(seen).toBe(work);
  });
});
