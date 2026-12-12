import { describe, it, expect, beforeEach, vi } from 'vitest';
import { cpSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { git } from '../src/tools/git';

vi.setConfig({ testTimeout: 180_000 }); // each ticket runs the pipeline with real npm test runs
let src: string, fake: FakeBackend, f: ReturnType<typeof createFactory>;
const t = (id: string, file: string) => ({ id, title: `Task ${id}`, description: `do ${id}`, files: [`src/${file}.js`], dependsOn: [], test: `test/${file}.test.js`, acceptance: 'tests pass' });
const tool = (req: any, n: string) => req.tools.find((x: any) => x.name === n);
const queueTicket = (id: string, file: string, fn: string, expr: string, expected: number) => {
  fake.queueObject({ summary: 'Use node:test; add tests.' });
  fake.queueObject({ goal: id, userStories: [], acceptanceCriteria: ['works'], outOfScope: [], assumptions: [] });
  fake.queueObject({ tasks: [t(id, file)] });
  fake.queueAgent(async (req: any) => {
    await tool(req, 'write_file').execute({ path: `src/${file}.js`, content: `exports.${fn} = (a, b) => ${expr};` });
    await tool(req, 'write_file').execute({ path: `test/${file}.test.js`, content: `const t=require('node:test');const a=require('node:assert');t('${fn}',()=>a.equal(require('../src/${file}').${fn}(6,3),${expected}));` });
    return 'DONE';
  });
  fake.queueObject({ findings: [] }); fake.queueObject({ findings: [] }); fake.queueObject({ findings: [] }); // code, security, standards passes
};
const settle = async (itemId: string) => {
  for (let i = 0; i < 1200; i++) {
    const it = f.store.getItem(itemId)!; const run = it.runId ? f.store.getRun(it.runId) : undefined;
    if (run && !f.runner.isActive(run.id) && !['queued', 'running'].includes(run.status)) return run;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('ticket did not settle');
};

beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), 'tkt-e2e-'));
  src = join(root, 'src-repo');
  cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
  await git(src, ['init', '-q']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);
  fake = new FakeBackend();
  f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'state'), backend: fake, sleep: async () => {}, env: {} });
});

describe('tickets end to end', () => {
  it('runs two tickets in order, the second on top of the first', async () => {
    const { project } = f.store.ensureProject({ repo: src, name: 'app' });
    const a = f.store.createItem({ projectId: project.id, kind: 'ticket', title: 'add sub', description: '' });
    const b = f.store.createItem({ projectId: project.id, kind: 'ticket', title: 'add div', description: '' });
    queueTicket('t1', 'sub', 'sub', 'a - b', 3);
    queueTicket('t2', 'div', 'div', 'a / b', 2);
    await f.scheduler.tick();
    const runA = await settle(a.id); const runB = await settle(b.id);
    expect(['completed', 'completed_with_issues']).toContain(runA.status);
    expect(['completed', 'completed_with_issues']).toContain(runB.status);
    expect(runB.createdAt).toBeGreaterThanOrEqual(runA.updatedAt); // strictly one after the other
    // ticket two's workdir holds ticket one's file: it was built on top
    expect(existsSync(join(runB.workdir, 'src', 'sub.js'))).toBe(true);
    expect(existsSync(join(runB.workdir, 'src', 'div.js'))).toBe(true);
    expect(f.store.getItem(b.id)!.status).toBe('active');
  });

  it('absorbs an amendment into the running ticket and the ticket still completes', async () => {
    const { project } = f.store.ensureProject({ repo: src, name: 'app' });
    const a = f.store.createItem({ projectId: project.id, kind: 'ticket', title: 'add sub', description: '' });
    fake.queueObject({ summary: 'Use node:test; add tests.' });
    fake.queueObject({ goal: 'sub', userStories: [], acceptanceCriteria: ['works'], outOfScope: [], assumptions: [] });
    fake.queueObject({ tasks: [t('t1', 'sub')] });
    let amendId = '';
    fake.queueAgent(async (req: any) => {
      // while the first task is being built, an amendment arrives for the same ticket
      const run = f.store.getRun(f.store.getItem(a.id)!.runId!)!;
      const amend = f.store.createItem({ projectId: project.id, kind: 'amendment', title: 'also add mul', description: '', parentId: a.id });
      amendId = amend.id;
      void f.runner.requestChange(run.id, 'also add mul', amend.id);
      await tool(req, 'write_file').execute({ path: 'src/sub.js', content: 'exports.sub = (a, b) => a - b;' });
      await tool(req, 'write_file').execute({ path: 'test/sub.test.js', content: "const t=require('node:test');const a=require('node:assert');t('sub',()=>a.equal(require('../src/sub').sub(6,3),3));" });
      return 'DONE';
    });
    fake.queueObject({ spec: { goal: 'sub and mul', userStories: [], acceptanceCriteria: ['works'], outOfScope: [], assumptions: [] }, added: [t('t2', 'mul')], changed: [], removed: [] });
    fake.queueAgent(async (req: any) => {
      await tool(req, 'write_file').execute({ path: 'src/mul.js', content: 'exports.mul = (a, b) => a * b;' });
      await tool(req, 'write_file').execute({ path: 'test/mul.test.js', content: "const t=require('node:test');const a=require('node:assert');t('mul',()=>a.equal(require('../src/mul').mul(6,3),18));" });
      return 'DONE';
    });
    fake.queueObject({ findings: [] }); fake.queueObject({ findings: [] }); fake.queueObject({ findings: [] }); // code, security, standards passes
    await f.scheduler.tick();
    const run = await settle(a.id);
    expect(['completed', 'completed_with_issues']).toContain(run.status);
    expect(f.store.getItem(amendId)!.status).toBe('applied');
    expect(existsSync(join(run.workdir, 'src', 'mul.js'))).toBe(true);
  });
});
