import { describe, it, expect, beforeEach, vi } from 'vitest';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { git } from '../src/tools/git';

vi.setConfig({ testTimeout: 180_000 }); // real npm test runs per task
let src: string, fake: FakeBackend, f: ReturnType<typeof createFactory>;
const t1 = { id: 't1', title: 'Task t1', description: 'do t1', files: ['src/mul.js'], dependsOn: [], test: 'test/mul.test.js', acceptance: 'tests pass' };
const tool = (req: any, n: string) => req.tools.find((x: any) => x.name === n);
const write = (files: Record<string, string>) => async (req: any) => { for (const [path, content] of Object.entries(files)) await tool(req, 'write_file').execute({ path, content }); return 'DONE'; };
const NODE_TEST = "const t=require('node:test');const a=require('node:assert');";
const build = write({ 'src/mul.js': 'exports.mul = (a, b) => a * b;', 'test/mul.test.js': `${NODE_TEST}t('mul',()=>a.equal(require('../src/mul').mul(2,3),6));` });
const fixBuild = write({ 'src/mul.js': "exports.mul = (a, b) => { if (typeof a !== 'number' || typeof b !== 'number') throw new TypeError('numbers only'); return a * b; };", 'test/mul2.test.js': `${NODE_TEST}t('mul rejects text',()=>a.throws(()=>require('../src/mul').mul('x',3)));` });
const badFix = write({ 'src/bad.js': 'exports.b = 1;', 'test/bad.test.js': "require('node:test')('x',()=>{throw new Error('fail')});" });
const queueUpToBuild = () => {
  fake.queueObject({ summary: 'Use node:test; add tests.' });
  fake.queueObject({ goal: 'Add multiply', userStories: [], acceptanceCriteria: ['multiply(2,3)=6'], outOfScope: [], assumptions: [] });
  fake.queueObject({ tasks: [t1] });
  fake.queueAgent(build);
};
const review = (...codeFindings: any[]) => { fake.queueObject({ findings: codeFindings }); fake.queueObject({ findings: [] }); fake.queueObject({ findings: [] }); }; // code, security, standards
const warn = { severity: 'warn', file: 'src/mul.js', message: 'mul does not check that both arguments are numbers' };
const fixPlan = { tasks: [{ title: 'Validate mul arguments', description: 'mul must throw TypeError for non-numbers', files: ['src/mul.js'], test: 'test/mul2.test.js', acceptance: 'mul("x",3) throws' }], skipped: [] };
const report = (id: string) => JSON.parse(readFileSync(join(f.artifacts.dir(id), 'report.json'), 'utf8'));

beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), 'rfrun-'));
  src = join(root, 'src-repo');
  cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
  await git(src, ['init', '-q']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);
  fake = new FakeBackend();
  f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'state'), backend: fake, sleep: async () => {}, env: {} });
});

describe('review fix round', () => {
  it('fixes a warn finding, re-reviews, and completes clean', async () => {
    queueUpToBuild(); review(warn);
    fake.queueObject(fixPlan); fake.queueAgent(fixBuild); review();
    const id = await f.runner.createRun({ repo: src, requirement: 'add a multiply function' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed');
    expect(report(id)).toMatchObject({ tasksDone: 2, tasksTotal: 2, tickets: 0 });
    const types = f.store.listEvents(id).map((e) => e.type);
    expect(types).toContain('review.fix_planned');
    expect(await git(run.workdir, ['log', '--oneline'])).toContain('Validate mul arguments');
  });

  it('does nothing extra when the reviewers find nothing (queue is consumed exactly as before)', async () => {
    queueUpToBuild(); review();
    const id = await f.runner.createRun({ repo: src, requirement: 'add a multiply function' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed');
    expect(report(id).tasksTotal).toBe(1);
    expect(f.store.listEvents(id).map((e) => e.type)).not.toContain('review.fix_planned');
  });

  it('REVIEW FOCUS 1: skipped findings build nothing and the run still finishes', async () => {
    queueUpToBuild(); review({ severity: 'warn', file: 'src/mul.js', message: 'the diff was truncated so the route cannot be confirmed' });
    fake.queueObject({ tasks: [], skipped: [{ finding: 'route cannot be confirmed', reason: 'truncated diff' }] });
    const id = await f.runner.createRun({ repo: src, requirement: 'add a multiply function' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed');
    expect(report(id).tasksTotal).toBe(1);
  });

  it('feature off: maxReviewFixRounds 0 never plans fixes', async () => {
    f.config.patch({ limits: { maxReviewFixRounds: 0 } });
    queueUpToBuild(); review(warn); // no planner object queued: a call would fail the run
    const id = await f.runner.createRun({ repo: src, requirement: 'add a multiply function' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed');
    expect(report(id).tasksTotal).toBe(1);
  });

  it('REVIEW FOCUS 2: a blocker the fix does not resolve is ticketed after exactly one round', async () => {
    const blocker = { severity: 'blocker', file: 'src/mul.js', message: 'multiplication overflows silently' };
    queueUpToBuild(); review(blocker);
    fake.queueObject(fixPlan); fake.queueAgent(fixBuild); review(blocker); // the second review still finds it
    const id = await f.runner.createRun({ repo: src, requirement: 'add a multiply function' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed_with_issues');
    expect(report(id).tickets).toBeGreaterThan(0);
    expect(f.store.listEvents(id).filter((e) => e.type === 'review.fix_planned')).toHaveLength(1);
  });

  it('REVIEW FOCUS 3: a fix task that fails is reset, ticketed, and the run still finishes', async () => {
    queueUpToBuild(); review(warn);
    fake.queueObject(fixPlan); for (let i = 0; i < 4; i++) fake.queueAgent(badFix); review();
    const id = await f.runner.createRun({ repo: src, requirement: 'add a multiply function' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed_with_issues');
    expect(report(id)).toMatchObject({ tasksDone: 1, tasksTotal: 2 });
    expect(await git(run.workdir, ['status', '--porcelain'])).toBe(''); // failed fix left nothing behind
    const plan = JSON.parse(readFileSync(join(f.artifacts.dir(id), 'plan.json'), 'utf8'));
    expect(plan.tasks.find((t: any) => t.id === 'rf1-1').status).toBe('failed');
  });
  it('skips the deploy smoke test by default: completed, nothing ticketed, and the report says it was not verified', async () => {
    queueUpToBuild(); review();
    const id = await f.runner.createRun({ repo: src, requirement: 'add a multiply function' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed');
    expect(JSON.parse(readFileSync(join(f.artifacts.dir(id), 'deploy.json'), 'utf8'))).toMatchObject({ ok: true, verified: false });
    expect(report(id).notVerified.join(' ')).toContain('Deploy smoke test is off');
    expect(f.store.listEvents(id).map((e) => e.type)).toContain('deploy.skipped');
  });
});
