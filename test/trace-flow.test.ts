import { describe, it, expect, vi } from 'vitest';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { git } from '../src/tools/git';
import { buildTree } from '../src/observability/tree';
import { buildTranscript } from '../src/observability/transcript';

vi.setConfig({ testTimeout: 240_000 });
const tool = (req: any, n: string) => req.tools.find((x: any) => x.name === n);

describe('a failing first attempt is traced end to end', () => {
  it('two attempts, a verify→builder feedback handoff, and a readable transcript', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tf-'));
    const src = join(root, 'src-repo');
    cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
    await git(src, ['init', '-q']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);
    const fake = new FakeBackend();
    const f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'state'), backend: fake, sleep: async () => {}, env: {} });
    f.config.patch({ limits: { maxReviewFixRounds: 0, maxFeedbackRounds: 0 } });
    fake.queueObject({ summary: 'Use node:test.' });
    fake.queueObject({ goal: 'g', userStories: [], acceptanceCriteria: ['a'], outOfScope: [], assumptions: [] });
    fake.queueObject({ tasks: [{ id: 't1', title: 'Task t1', description: 'do t1', files: ['src/t1.js'], dependsOn: [], test: 'test/t1.test.js', acceptance: 'tests pass' }] });
    const testFile = "const t=require('node:test');const a=require('node:assert');t('t1',()=>a.equal(require('../src/t1').t1,1));";
    fake.queueAgent(async (req: any) => { await tool(req, 'write_file').execute({ path: 'src/t1.js', content: 'exports.t1 = 2;' }); await tool(req, 'write_file').execute({ path: 'test/t1.test.js', content: testFile }); return 'DONE'; });
    fake.queueAgent(async (req: any) => { await tool(req, 'write_file').execute({ path: 'src/t1.js', content: 'exports.t1 = 1;' }); return 'DONE'; });
    for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
    const id = await f.runner.createRun({ repo: src, requirement: 'do t1' });
    await f.runner.execute(id);

    const events = f.store.listEvents(id, 0, 100000);
    const flat: any[] = []; const walk = (n: any) => { flat.push(n); n.children.forEach(walk); };
    buildTree(events as any).forEach(walk);
    const task = flat.find((n) => n.kind === 'task' && n.name === 't1')!;
    expect(task.children.filter((c: any) => c.kind === 'attempt')).toHaveLength(2);
    const verify = flat.find((n) => n.kind === 'verify')!;
    expect(verify.children.some((c: any) => c.kind === 'check')).toBe(true);
    const fb = events.filter((e) => e.type === 'handoff' && (e.data as any).kind === 'feedback');
    expect(fb).toHaveLength(1);
    expect(f.blobs.get(id, (fb[0].data as any).blob)).toMatch(/fail/i);
    const items = buildTranscript(events as any, 't1');
    expect(items.map((i) => i.kind)).toEqual(expect.arrayContaining(['attempt', 'prompt', 'tool', 'verify', 'handoff', 'commit']));
  });
});
