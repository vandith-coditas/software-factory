import { describe, it, expect, vi } from 'vitest';
import { cpSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { git } from '../src/tools/git';
import { spanOf } from '../src/observability/spanOf';
import { buildTree } from '../src/observability/tree';

vi.setConfig({ testTimeout: 240_000 });
const tool = (req: any, n: string) => req.tools.find((x: any) => x.name === n);

describe('spanOf', () => {
  it('runs fn with a no-op handle when no tracer is present', async () => {
    expect(await spanOf({ runId: 'r' }, 'stage', 'x', {}, async (h) => { h.set({ a: 1 }); return 7; })).toBe(7);
  });
});

describe('a run is traced', () => {
  it('records stage, task, llm, tool and commit spans, handoffs, and trace.jsonl', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tw-'));
    const src = join(root, 'src-repo');
    cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
    await git(src, ['init', '-q']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);
    const fake = new FakeBackend();
    const f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'state'), backend: fake, sleep: async () => {}, env: {} });
    fake.queueObject({ summary: 'Use node:test.' });
    fake.queueObject({ goal: 'g', userStories: [], acceptanceCriteria: ['a'], outOfScope: [], assumptions: [] });
    fake.queueObject({ tasks: [{ id: 't1', title: 'Task t1', description: 'do t1', files: ['src/t1.js'], dependsOn: [], test: 'test/t1.test.js', acceptance: 'tests pass' }] });
    fake.queueAgent(async (req: any) => {
      await tool(req, 'write_file').execute({ path: 'src/t1.js', content: 'exports.t1 = 1;' });
      await tool(req, 'write_file').execute({ path: 'test/t1.test.js', content: "const t=require('node:test');const a=require('node:assert');t('t1',()=>a.equal(require('../src/t1').t1,1));" });
      return 'DONE';
    });
    for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
    const id = await f.runner.createRun({ repo: src, requirement: 'do t1' });
    await f.runner.execute(id);

    const events = f.store.listEvents(id, 0, 100000);
    const flat: any[] = []; const walk = (n: any) => { flat.push(n); n.children.forEach(walk); };
    buildTree(events as any).forEach(walk);
    const kinds = new Set(flat.map((n) => n.kind));
    for (const k of ['stage', 'task', 'attempt', 'llm', 'tool', 'verify', 'check', 'commit']) expect(kinds.has(k as any), k).toBe(true);
    expect(flat.map((n) => n.name)).toEqual(expect.arrayContaining(['discover', 'spec', 'plan', 'build', 'review', 't1']));
    expect(flat.every((n) => n.status !== 'cancelled')).toBe(true);
    const tool1 = flat.find((n) => n.kind === 'tool' && n.name === 'write_file')!;
    expect(f.blobs.get(id, tool1.attrs.diffBlob)).toContain('exports.t1');
    const hk = events.filter((e) => e.type === 'handoff').map((e: any) => e.data.kind);
    expect(hk).toEqual(expect.arrayContaining(['conventions', 'spec', 'plan', 'prompt']));
    expect(existsSync(join(f.artifacts.dir(id), 'trace.jsonl'))).toBe(true);
    expect(readFileSync(join(f.artifacts.dir(id), 'trace.jsonl'), 'utf8')).toContain('"kind":"llm"');
  });
});
