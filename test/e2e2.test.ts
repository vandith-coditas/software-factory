import { describe, it, expect, beforeEach, vi } from 'vitest';
import { existsSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { git } from '../src/tools/git';

vi.setConfig({ testTimeout: 120_000 });
let src: string, fake: FakeBackend, f: ReturnType<typeof createFactory>;
const t = (id: string, deps: string[] = []) => ({ id, title: `Task ${id}`, description: `do ${id}`, files: [], dependsOn: deps, test: 'x', acceptance: 'ok' });
const tool = (req: any, n: string) => req.tools.find((x: any) => x.name === n);
const reviewClean = () => { fake.queueObject({ findings: [] }); fake.queueObject({ findings: [] }); };
const spec = { goal: 'g', userStories: [], acceptanceCriteria: ['c'], outOfScope: [], assumptions: [] };
const delta = (tasks: any[]) => ({ spec, added: tasks, changed: [], removed: [] });
const writer = (name: string) => async (req: any) => { await tool(req, 'write_file').execute({ path: `${name}.py`, content: `print('${name}')\n` }); return 'DONE'; };

beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), 'e2e2-'));
  src = join(root, 'repo'); await git(root, ['init', '-q', src]); writeFileSync(join(src, 'main.py'), 'print(1)\n');
  await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);
  fake = new FakeBackend(); f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'state'), backend: fake, sleep: async () => {}, env: {} });
});
const plan = (tasks: any[]) => { fake.queueObject(spec); fake.queueObject({ tasks }); };

describe('C1 nothing verified is never "completed"', () => {
  it('a repo with no tests ends completed_with_issues and says so', async () => {
    plan([t('t1')]); fake.queueAgent(writer('feature')); reviewClean();
    const id = await f.runner.createRun({ repo: src, requirement: 'x' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed_with_issues');
    expect(f.store.listEvents(id).some((e) => e.type === 'ticket.created' && String(e.data.title).match(/not verified|nothing/i))).toBe(true);
  });
  it('a task whose agent changed nothing is not done', async () => {
    plan([t('t1')]); for (let i = 0; i < 4; i++) fake.queueAgent(async () => 'DONE'); reviewClean();
    const id = await f.runner.createRun({ repo: src, requirement: 'x' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('blocked');
  });
});

describe('I4 change requests', () => {
  it('two simultaneous requests on an idle run are both absorbed', async () => {
    plan([t('t1')]); fake.queueAgent(writer('one')); reviewClean();
    const id = await f.runner.createRun({ repo: src, requirement: 'x' });
    await f.runner.execute(id);
    fake.queueObject(delta([t('t2')])); fake.queueObject(delta([t('t3')]));
    fake.queueAgent(writer('two')); fake.queueAgent(writer('three')); reviewClean();
    await Promise.all([f.runner.requestChange(id, 'a'), f.runner.requestChange(id, 'b')]);
    const p = JSON.parse(readFileSync(join(f.artifacts.dir(id), 'plan.json'), 'utf8'));
    expect(p.tasks.map((x: any) => [x.id, x.status])).toEqual([['t1', 'done'], ['t2', 'done'], ['t3', 'done']]);
  });
  it('an invalid change request becomes a ticket instead of failing the run', async () => {
    plan([t('t1')]); fake.queueAgent(writer('one')); reviewClean();
    const id = await f.runner.createRun({ repo: src, requirement: 'x' });
    await f.runner.execute(id);
    const cyc = delta([t('t2', ['t3']), t('t3', ['t2'])]); fake.queueObject(cyc); fake.queueObject(cyc); reviewClean();
    await f.runner.requestChange(id, 'bad');
    expect(f.store.getRun(id)!.status).not.toBe('failed');
    expect(f.store.listEvents(id).some((e) => e.type === 'ticket.created' && String(e.data.title).match(/change request/i))).toBe(true);
  });
});

describe('I6 resume cleans up a crashed attempt', () => {
  it('uncommitted leftovers of a crashed task are removed before the retry', async () => {
    plan([t('t1')]);
    fake.queueAgent(async (req) => { await tool(req, 'write_file').execute({ path: 'stray.txt', content: 'half done' }); throw new Error('simulated crash'); });
    const id = await f.runner.createRun({ repo: src, requirement: 'x' });
    await expect(f.runner.execute(id)).rejects.toThrow();
    f.runner.recover();
    let strayPresent = true;
    fake.queueAgent(async (req) => { strayPresent = existsSync(join(f.store.getRun(id)!.workdir, 'stray.txt')); return writer('one')(req); });
    reviewClean();
    await f.runner.execute(id);
    expect(strayPresent).toBe(false);
  });
});
