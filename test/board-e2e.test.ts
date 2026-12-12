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
describe('board end to end', () => {
  it('a finished run reads as a finished board, a slide-20 status and ordered stations', async () => {
    f.config.patch({ deploy: { enabled: true } }); // this test checks the deploy station
    queueDiscoverSpecPlan([t('t1')]);
    fake.queueAgent(goodBuild('mul', 'exports.mul = (a, b) => a * b;', "const t=require('node:test');const a=require('node:assert');t('mul',()=>a.equal(require('../src/mul').mul(2,3),6));"));
    reviewClean();
    const id = await f.runner.createRun({ repo: src, requirement: 'add a multiply function' });
    await f.runner.execute(id);
    const { boardFor, statusFor } = await import('../src/board/service');
    const b = boardFor(f, id)!;
    expect(b.run).toMatchObject({ status: 'completed', station: 'done' });
    expect(b.tasks[0]).toMatchObject({ id: 't1', column: 'done', phase: 'done', agent: 'builder' });
    expect(b.tasks[0].commit).toBeTruthy();
    expect(b.totals).toMatchObject({ tasksDone: 1, tasksTotal: 1, commits: 1 });
    expect(b.tasks[0].tokens.calls).toBeGreaterThan(0);
    expect(statusFor(f, id)).toContain('task:     1 of 1 · done');
    const stations = f.store.listEvents(id).map((e) => e.type === 'station.changed' ? e.data.station : null).filter(Boolean) as string[];
    expect(stations).toEqual(expect.arrayContaining(['discover', 'spec', 'plan', 'build', 'test', 'review', 'deploy', 'done']));
    expect(stations.indexOf('build')).toBeLessThan(stations.indexOf('test'));
    expect(stations.indexOf('test')).toBeLessThan(stations.indexOf('review'));
  });
});
