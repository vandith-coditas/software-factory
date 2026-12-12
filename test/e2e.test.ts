import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.setConfig({ testTimeout: 120_000 }); // each scenario spawns real npm test runs; Windows is slow
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { git } from '../src/tools/git';

let src: string, state: string, fake: FakeBackend, f: ReturnType<typeof createFactory>;
const t = (id: string, deps: string[] = []) => ({ id, title: `Task ${id}`, description: `do ${id}`, files: ['src/math.js'], dependsOn: deps, test: 'test/math.test.js', acceptance: 'tests pass' });
const tool = (req: any, n: string) => req.tools.find((x: any) => x.name === n);

beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), 'e2e-'));
  src = join(root, 'src-repo'); state = join(root, 'state');
  cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
  await git(src, ['init', '-q']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);
  fake = new FakeBackend();
  f = createFactory({ stateDir: state, configDir: state, backend: fake, sleep: async () => {}, env: {} });
});

const queueDiscoverSpecPlan = (tasks: any[]) => {
  fake.queueObject({ summary: 'Use node:test; add tests; no custom login.' });
  fake.queueObject({ goal: 'Add multiply', userStories: [], acceptanceCriteria: ['multiply(2,3)=6'], outOfScope: [], assumptions: [{ what: 'Integers only', why: 'spec silent', alternative: 'floats', reverse: 'handle floats' }] });
  fake.queueObject({ tasks });
};
const goodBuild = (name: string, body: string, testBody: string) => async (req: any) => {
  await tool(req, 'write_file').execute({ path: `src/${name}.js`, content: body });
  await tool(req, 'write_file').execute({ path: `test/${name}.test.js`, content: testBody });
  return 'DONE';
};
const reviewClean = () => { fake.queueObject({ findings: [] }); fake.queueObject({ findings: [] }); };

describe('end to end', () => {
  it('runs the whole pipeline hands-off and reports honestly', async () => {
    f.config.patch({ deploy: { enabled: true } }); // exercise the real smoke test
    queueDiscoverSpecPlan([t('t1')]);
    fake.queueAgent(goodBuild('mul', 'exports.mul = (a, b) => a * b;', "const t=require('node:test');const a=require('node:assert');t('mul',()=>a.equal(require('../src/mul').mul(2,3),6));"));
    reviewClean();
    const id = await f.runner.createRun({ repo: src, requirement: 'add a multiply function' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed');
    const report = JSON.parse(readFileSync(join(f.artifacts.dir(id), 'report.json'), 'utf8'));
    expect(report).toMatchObject({ tasksDone: 1, tasksTotal: 1, humanInputs: 0, assumptions: 1, tickets: 0 });
    expect(report.tests.passed).toBeGreaterThan(0);
    expect(report.commits).toHaveLength(1);
    const log = await git(run.workdir, ['log', '--oneline']);
    expect(log).toContain('Task t1');
    const stray = await git(run.workdir, ['status', '--porcelain']);
    expect(stray).toBe('');
    const types = f.store.listEvents(id).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['stage.started', 'task.done', 'verify.result', 'assumption', 'run.completed']));
    expect(readFileSync(join(f.artifacts.dir(id), 'deploy.json'), 'utf8')).toContain('"verified": true');
  });

  it('a task that cannot pass is parked, a ticket is raised, other work survives', async () => {
    queueDiscoverSpecPlan([t('t1'), t('t2')]);
    let n = 0;
    const bad = async (req: any) => { n++; await tool(req, 'write_file').execute({ path: `test/bad${n}.test.js`, content: `require('node:test')('b${n}',()=>{throw new Error('fail ${n}')});` }); return 'DONE'; };
    fake.queueAgent(bad); fake.queueAgent(bad); fake.queueAgent(bad); fake.queueAgent(bad); // t1 attempts (3 retries + 1)
    fake.queueAgent(goodBuild('ok', 'exports.ok = 1;', "require('node:test')('ok',()=>{});")); // t2 runs next (independent of t1), before the feedback round
    fake.queueAgent(bad); fake.queueAgent(bad); fake.queueAgent(bad); fake.queueAgent(bad); // feedback round for t1
    reviewClean();
    const id = await f.runner.createRun({ repo: src, requirement: 'x' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed_with_issues');
    const plan = JSON.parse(readFileSync(join(f.artifacts.dir(id), 'plan.json'), 'utf8'));
    expect(plan.tasks.find((p: any) => p.id === 't1').status).toBe('failed');
    expect(plan.tasks.find((p: any) => p.id === 't2').status).toBe('done'); // failed t1 must not poison independent t2
    const types = f.store.listEvents(id).map((e) => e.type);
    expect(types).toContain('task.failed');
    expect(types).toContain('ticket.created');
    expect(f.store.listEscalations(id).length).toBeGreaterThan(0);
  });

  it('REVIEW FOCUS 6: resume after a crash skips finished stages and tasks', async () => {
    queueDiscoverSpecPlan([t('t1'), t('t2', ['t1'])]);
    fake.queueAgent(goodBuild('one', 'exports.a=1;', "require('node:test')('a',()=>{});"));
    fake.queueAgent(async () => { throw new Error('simulated crash'); });
    const id = await f.runner.createRun({ repo: src, requirement: 'x' });
    await expect(f.runner.execute(id)).rejects.toThrow(/simulated crash|failed on all models|no queued/i);
    f.runner.recover();
    const callsBefore = fake.calls.length;
    fake.queueAgent(goodBuild('two', 'exports.b=2;', "require('node:test')('b',()=>{});"));
    reviewClean();
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed');
    const after = fake.calls.slice(callsBefore);
    expect(after.filter((c) => c.kind === 'agent')).toHaveLength(1);      // only t2 was rebuilt
    // only the two reviewers, no discover/spec/plan (the advisory standards audit starts with 'Rules:' and is not counted)
    expect(after.filter((c) => c.kind === 'object' && !c.prompt?.startsWith('Rules:'))).toHaveLength(2);
  });

  it('absorbs a change request by re-running only affected tasks and records a human input', async () => {
    queueDiscoverSpecPlan([t('t1')]);
    fake.queueAgent(goodBuild('one', 'exports.a=1;', "require('node:test')('a',()=>{});"));
    reviewClean();
    const id = await f.runner.createRun({ repo: src, requirement: 'x' });
    await f.runner.execute(id);
    fake.queueObject({ spec: { goal: 'g2', acceptanceCriteria: ['c'], userStories: [], outOfScope: [], assumptions: [] }, added: [t('t2')], changed: [], removed: [] });
    fake.queueAgent(goodBuild('two', 'exports.b=2;', "require('node:test')('b',()=>{});"));
    reviewClean();
    await f.runner.requestChange(id, 'also add feature two');
    const plan = JSON.parse(readFileSync(join(f.artifacts.dir(id), 'plan.json'), 'utf8'));
    expect(plan.tasks.map((x: any) => [x.id, x.status])).toEqual([['t1', 'done'], ['t2', 'done']]);
    expect(f.store.countHumanInputs(id)).toBe(1);
    expect(fake.calls.filter((c) => c.kind === 'agent')).toHaveLength(2);
  });

  it('absorbs a change request that arrives while the run is executing', async () => {
    queueDiscoverSpecPlan([t('t1')]);
    const id = await f.runner.createRun({ repo: src, requirement: 'x' });
    fake.queueAgent(async (req) => {
      await f.runner.requestChange(id, 'also add feature two'); // arrives midway, while t1 is building
      return goodBuild('one', 'exports.a=1;', "require('node:test')('a',()=>{});")(req);
    });
    fake.queueObject({ spec: { goal: 'g2', acceptanceCriteria: ['c'], userStories: [], outOfScope: [], assumptions: [] }, added: [t('t2')], changed: [], removed: [] });
    fake.queueAgent(goodBuild('two', 'exports.b=2;', "require('node:test')('b',()=>{});"));
    reviewClean();
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed');
    const plan = JSON.parse(readFileSync(join(f.artifacts.dir(id), 'plan.json'), 'utf8'));
    expect(plan.tasks.map((x: any) => [x.id, x.status])).toEqual([['t1', 'done'], ['t2', 'done']]);
    expect(f.store.listEvents(id).map((e) => e.type)).toContain('change.queued');
    expect(f.store.countHumanInputs(id)).toBe(1);
  });

  it('a diff containing a secret fails the gate and creates a ticket', async () => {
    queueDiscoverSpecPlan([t('t1')]);
    fake.queueAgent(goodBuild('leak', 'exports.k = "gsk_abcdefghijklmnopqrstuvwxyz123456";', "require('node:test')('k',()=>{});"));
    const id = await f.runner.createRun({ repo: src, requirement: 'x' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed_with_issues');
    expect(JSON.stringify(f.store.listEvents(id))).not.toContain('gsk_abcdefghijkl');
    expect(f.store.listEvents(id).some((e) => e.type === 'ticket.created' && String(e.data.title).includes('secrets'))).toBe(true);
  });
});
