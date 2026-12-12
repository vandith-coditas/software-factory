import { describe, it, expect, beforeEach, vi } from 'vitest';
import { cpSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { git } from '../src/tools/git';

vi.setConfig({ testTimeout: 240_000 });
let src: string, fake: FakeBackend, f: ReturnType<typeof createFactory>;
const tool = (req: any, n: string) => req.tools.find((x: any) => x.name === n);
const T = (id: string, files: string[], dependsOn: string[] = []) => ({ id, title: `Task ${id}`, description: `do ${id}`, files, dependsOn, test: `test/${id}.test.js`, acceptance: 'tests pass' });
const spec = { goal: 'g', userStories: [], acceptanceCriteria: ['a'], outOfScope: [], assumptions: [] };

/** One builder for every task: writes src/<file>.js and a passing test, where <file> comes from `fileFor`. Records the order tasks started and the peak number running together. */
let running = 0, peak = 0; const started: string[] = [];
const builder = (fileFor: (id: string) => string, hold = 150) => async (req: any) => {
  const id = /^TASK (\S+):/.exec(req.prompt)![1]; const file = fileFor(id);
  started.push(id); running++; peak = Math.max(peak, running);
  await tool(req, 'write_file').execute({ path: `src/${file}.js`, content: `exports.${id} = 1;` });
  await tool(req, 'write_file').execute({ path: `test/${id}.test.js`, content: `const t=require('node:test');const a=require('node:assert');t('${id}',()=>a.equal(require('../src/${file}').${id},1));` });
  await new Promise((r) => setTimeout(r, hold)); // long enough for the other task to start if it is going to
  running--; return 'DONE';
};
const queue = (tasks: any[], agent: (req: any) => Promise<string>, copies = tasks.length) => {
  fake.queueObject({ summary: 'Use node:test.' }); fake.queueObject(spec); fake.queueObject({ tasks });
  for (let i = 0; i < copies; i++) fake.queueAgent(agent);
  for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
};
const runIt = async () => { const id = await f.runner.createRun({ repo: src, requirement: 'do things' }); const run = await f.runner.execute(id); return { id, run }; };
const planOf = (id: string) => JSON.parse(readFileSync(join(f.artifacts.dir(id), 'plan.json'), 'utf8')).tasks as { id: string; status: string; commit?: string; note?: string }[];

beforeEach(async () => {
  running = 0; peak = 0; started.length = 0;
  const root = mkdtempSync(join(tmpdir(), 'par-'));
  src = join(root, 'src-repo');
  cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
  await git(src, ['init', '-q']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);
  fake = new FakeBackend();
  f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'state'), backend: fake, sleep: async () => {}, env: {} });
});

describe('parallel tasks', () => {
  it('default (1): independent tasks still run one at a time, in order', async () => {
    queue([T('t1', ['src/t1.js']), T('t2', ['src/t2.js'])], builder((id) => id));
    const { run } = await runIt();
    expect(run.status).toBe('completed');
    expect(peak).toBe(1);
    expect(started).toEqual(['t1', 't2']);
  });

  it('with 2: independent tasks with different files run together, and both land', async () => {
    f.config.patch({ limits: { maxParallelTasks: 2 } });
    queue([T('t1', ['src/t1.js']), T('t2', ['src/t2.js'])], builder((id) => id));
    const { id, run } = await runIt();
    expect(run.status).toBe('completed');
    expect(peak).toBe(2);
    const w = f.store.getRun(id)!.workdir;
    expect(existsSync(join(w, 'src/t1.js')) && existsSync(join(w, 'src/t2.js'))).toBe(true);
    expect(planOf(id).map((t) => t.status)).toEqual(['done', 'done']);
    expect(await git(w, ['log', '--format=%s'])).toMatch(/\[t1\][\s\S]*\[t2\]|\[t2\][\s\S]*\[t1\]/); // one squashed commit per task
    expect(await git(w, ['worktree', 'list'])).not.toMatch(/factory-task/); // all worktrees cleaned up
  });

  it('a dependent task waits for the tasks it depends on', async () => {
    f.config.patch({ limits: { maxParallelTasks: 3 } });
    queue([T('t1', ['src/t1.js']), T('t2', ['src/t2.js']), T('t3', ['src/t3.js'], ['t1', 't2'])], builder((id) => id));
    const { run } = await runIt();
    expect(run.status).toBe('completed');
    expect(started.indexOf('t3')).toBe(2); // third to start
    expect(peak).toBe(2);
  });

  it('tasks that list the same file never run together', async () => {
    f.config.patch({ limits: { maxParallelTasks: 2 } });
    queue([T('t1', ['src/shared.js']), T('t2', ['src/shared.js'])], builder((id) => `shared_${id}`));
    const { run } = await runIt();
    expect(run.status).toBe('completed');
    expect(peak).toBe(1);
  });

  it('REVIEW FOCUS 3: tasks that wrongly claim different files but both edit one file: the second is requeued and still succeeds, alone', async () => {
    f.config.patch({ limits: { maxParallelTasks: 2 } });
    // both write src/same.js with different content, so the second squash-merge conflicts
    const agent = async (req: any) => {
      const id = /^TASK (\S+):/.exec(req.prompt)![1];
      running++; peak = Math.max(peak, running); started.push(id);
      await tool(req, 'write_file').execute({ path: 'src/same.js', content: `exports.${id} = 1;\n` });
      await tool(req, 'write_file').execute({ path: `test/${id}.test.js`, content: `const t=require('node:test');const a=require('node:assert');t('${id}',()=>a.equal(1,1));` });
      await new Promise((r) => setTimeout(r, 150)); running--; return 'DONE';
    };
    queue([T('t1', ['src/a.js']), T('t2', ['src/b.js'])], agent, 3); // t2 builds twice: once in parallel, once alone
    const { id, run } = await runIt();
    expect(run.status).toBe('completed');
    expect(f.store.listEvents(id).some((e: any) => e.type === 'task.requeued')).toBe(true);
    expect(planOf(id).map((t) => t.status)).toEqual(['done', 'done']);
  });

  it('REVIEW FOCUS 6: a failing parallel task leaves the main workdir untouched, raises its escalation, and its sibling still lands', async () => {
    f.config.patch({ limits: { maxParallelTasks: 2, maxBuildRetries: 0, maxFeedbackRounds: 0 } });
    const agent = async (req: any) => {
      const id = /^TASK (\S+):/.exec(req.prompt)![1];
      await tool(req, 'write_file').execute({ path: `src/${id}.js`, content: `exports.${id} = 1;` });
      const body = id === 't2' ? 'throw new Error("boom")' : 'a.equal(1,1)';
      await tool(req, 'write_file').execute({ path: `test/${id}.test.js`, content: `const t=require('node:test');const a=require('node:assert');t('${id}',()=>{${body}});` });
      return 'DONE';
    };
    queue([T('t1', ['src/t1.js']), T('t2', ['src/t2.js'])], agent);
    const { id } = await runIt();
    const w = f.store.getRun(id)!.workdir;
    expect(planOf(id).map((t) => t.status)).toEqual(['done', 'failed']);
    expect(existsSync(join(w, 'src/t2.js'))).toBe(false);
    expect(await git(w, ['status', '--porcelain'])).toBe('');
    expect(f.store.listEvents(id).some((e: any) => e.type === 'escalation.raised' && e.data.taskId === 't2')).toBe(true);
  });

  it('REVIEW FOCUS 5: tasks left "running" by a crash are reset and their leftover worktrees removed on resume', async () => {
    f.config.patch({ limits: { maxParallelTasks: 2 } });
    queue([T('t1', ['src/t1.js']), T('t2', ['src/t2.js'])], builder((id) => id));
    const id = await f.runner.createRun({ repo: src, requirement: 'do things' });
    const w = f.store.getRun(id)!.workdir;
    const leftover = join(w, '..', `${w.split(/[\\/]/).pop()}-wt`, 't1');
    await git(w, ['worktree', 'add', '-q', '-b', `factory-task/${w.split(/[\\/]/).pop()}/t1`, leftover, 'HEAD']); // a crashed run's leftovers
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed');
    expect(await git(w, ['worktree', 'list'])).not.toMatch(/factory-task/);
  });
});
