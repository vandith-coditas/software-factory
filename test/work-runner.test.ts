import { describe, it, expect, beforeEach } from 'vitest';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { git, commitAll } from '../src/tools/git';

let src: string, fake: FakeBackend, f: ReturnType<typeof createFactory>;
const task = (id: string) => ({ id, title: `Task ${id}`, description: id, files: ['src/math.js'], dependsOn: [], test: 'test/math.test.js', acceptance: 'ok', status: 'pending' });
const spec = { goal: 'g', userStories: [], acceptanceCriteria: ['a'], outOfScope: [], assumptions: [] };

beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), 'wrun-'));
  src = join(root, 'src-repo');
  cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
  await git(src, ['init', '-q']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);
  fake = new FakeBackend();
  f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'state'), backend: fake, sleep: async () => {}, env: {} });
});

describe('createRun with a base', () => {
  it('REVIEW FOCUS 5: continues from the previous workdir but publishes to the real repo', async () => {
    const first = await f.runner.createRun({ repo: src, requirement: 'one' });
    const a = f.store.getRun(first)!;
    writeFileSync(join(a.workdir, 'ticket-one.txt'), 'built by ticket one');
    await commitAll(a.workdir, 'ticket one');

    const second = await f.runner.createRun({ repo: src, requirement: 'two', base: { workdir: a.workdir, branch: a.branch } });
    const b = f.store.getRun(second)!;
    expect(b.workdir).not.toBe(a.workdir);
    expect(b.branch).not.toBe(a.branch);
    expect(readFileSync(join(b.workdir, 'ticket-one.txt'), 'utf8')).toBe('built by ticket one');
    expect((await git(b.workdir, ['remote', 'get-url', 'origin'])).trim()).toBe(src);
    expect((await git(b.workdir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe(b.branch);
    // the review baseline is the base's tip, so ticket two is reviewed on its own changes
    expect(JSON.parse(readFileSync(join(f.artifacts.dir(second), 'baseline.json'), 'utf8')).baseSha).toBe((await git(a.workdir, ['rev-parse', 'HEAD'])).trim());
  });
  it('records the project and item on the run', async () => {
    const { project } = f.store.ensureProject({ repo: src, name: 'p' });
    const item = f.store.createItem({ projectId: project.id, kind: 'ticket', title: 't', description: '' });
    const id = await f.runner.createRun({ repo: src, requirement: 'x', projectId: project.id, itemId: item.id });
    expect(f.store.getRun(id)).toMatchObject({ projectId: project.id, itemId: item.id });
  });
  it('two runs created in the same millisecond get different workdirs', async () => {
    const [a, b] = await Promise.all([f.runner.createRun({ repo: src, requirement: 'a' }), f.runner.createRun({ repo: src, requirement: 'b' })]);
    expect(f.store.getRun(a)!.workdir).not.toBe(f.store.getRun(b)!.workdir);
  });
});

describe('onSettled and isActive', () => {
  it('fires after a run that fails, and the run is no longer active', async () => {
    const id = await f.runner.createRun({ repo: src, requirement: 'x' });
    const seen: string[] = [];
    f.runner.onSettled((r) => seen.push(`${r}:${f.runner.isActive(r)}`));
    await expect(f.runner.execute(id)).rejects.toThrow(); // nothing queued in FakeBackend
    expect(seen).toEqual([`${id}:false`]);
  });
});

describe('amendment outcomes', () => {
  const prime = async () => {
    const { project } = f.store.ensureProject({ repo: src, name: 'p' });
    const parent = f.store.createItem({ projectId: project.id, kind: 'ticket', title: 'parent', description: '' });
    const id = await f.runner.createRun({ repo: src, requirement: 'x', projectId: project.id, itemId: parent.id });
    f.store.updateItem(parent.id, { status: 'active', runId: id });
    f.artifacts.write(id, 'spec.json', spec);
    const plan = { tasks: [{ ...task('t1'), status: 'done' }] };
    f.artifacts.write(id, 'plan.json', plan);
    const amend = f.store.createItem({ projectId: project.id, kind: 'amendment', title: 'also this', description: '', parentId: parent.id });
    return { id, plan, amend };
  };
  const drain = (id: string, plan: unknown) => {
    const run = f.store.getRun(id)!; const r = f.runner as any;
    return r.drainPending(r.ctx(run), plan, { standardsSummary: 's' }, 'map');
  };

  it('marks the amendment applied and emits change.applied when the plan delta is absorbed', async () => {
    const { id, plan, amend } = await prime();
    fake.queueObject({ spec, added: [task('t2')], changed: [], removed: [] });
    (f.runner as any).pending.set(id, [{ text: 'also this', itemId: amend.id }]);
    const next = await drain(id, plan);
    expect(next.tasks.map((t: any) => t.id)).toEqual(['t1', 't2']);
    expect(f.store.getItem(amend.id)!.status).toBe('applied');
    expect(f.store.listEvents(id).some((e) => e.type === 'change.applied' && e.data.itemId === amend.id)).toBe(true);
  });
  it('marks it failed with a scrubbed note and keeps the plan when the delta cannot be applied', async () => {
    const { id, plan, amend } = await prime();
    // nothing queued: the planner call fails
    (f.runner as any).pending.set(id, [{ text: 'also this', itemId: amend.id }]);
    const next = await drain(id, plan);
    expect(next.tasks.map((t: any) => t.id)).toEqual(['t1']);
    const item = f.store.getItem(amend.id)!;
    expect(item.status).toBe('failed');
    expect(item.note).toContain('no queued object');
    expect(f.store.listEvents(id).some((e) => e.type === 'change.failed')).toBe(true);
  });
  it('a change without an item (the old endpoint) still works', async () => {
    const { id, plan } = await prime();
    fake.queueObject({ spec, added: [task('t2')], changed: [], removed: [] });
    (f.runner as any).pending.set(id, [{ text: 'plain change' }]);
    expect((await drain(id, plan)).tasks).toHaveLength(2);
  });
});

it('cloneOnto leaves no stray remote branches pointing at the old workdir', async () => {
  const first = await f.runner.createRun({ repo: src, requirement: 'one' });
  const a = f.store.getRun(first)!;
  const second = await f.runner.createRun({ repo: src, requirement: 'two', base: { workdir: a.workdir, branch: a.branch } });
  const b = f.store.getRun(second)!;
  expect(existsSync(b.workdir)).toBe(true);
  expect((await git(b.workdir, ['remote'])).trim()).toBe('origin');
});
