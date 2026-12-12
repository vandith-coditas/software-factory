import { describe, it, expect, vi } from 'vitest';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { git } from '../src/tools/git';
import { hiddenName, redactHidden } from '../src/stages/tester';

vi.setConfig({ testTimeout: 240_000 });
const tool = (req: any, n: string) => req.tools.find((x: any) => x.name === n);
const T = (id: string, extra: any = {}) => ({ id, title: `Task ${id}`, description: `Export ${id}() from src/${id}.js returning 1`, files: [`src/${id}.js`], dependsOn: [], test: `test/${id}.test.js`, acceptance: `${id}() returns 1`, ...extra });
const spec = { goal: 'goal-text', userStories: [], acceptanceCriteria: ['criterion-A'], outOfScope: [], assumptions: [] };
const hiddenFor = (id: string) => ({ files: [{ path: `test/${id}.test.js`, content: `const t=require('node:test');const a=require('node:assert');\nt('${id} returns one for the ticket', () => {\n  const SECRET_EXPECTATION = require('../src/${id}').${id}();\n  a.equal(SECRET_EXPECTATION, 1, 'expected ${id}() to return 1');\n});\n` }] });
const builderOwnTest = (id: string) => `const t=require('node:test');t('own ${id}',()=>{});`;

async function rig(over: any = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ht-'));
  const src = join(root, 'src-repo');
  cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
  await git(src, ['init', '-q']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);
  const fake = new FakeBackend();
  const f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'state'), backend: fake, sleep: async () => {}, env: {} });
  f.config.patch({ limits: { hiddenTests: true, maxReviewFixRounds: 0, maxFeedbackRounds: 0, ...over } });
  return { f, fake, src };
}
const run = async (f: any, src: string) => { const id = await f.runner.createRun({ repo: src, requirement: 'do things' }); const r = await f.runner.execute(id); return { id, run: r }; };

describe('hidden tests (the tester agent)', () => {
  it('hiddenName keeps the test glob and rejects unsafe paths', () => {
    expect(hiddenName('test/a.test.js')).toBe('test/a.hidden.test.js');
    expect(hiddenName('src/x.spec.ts')).toBe('src/x.hidden.spec.ts');
    expect(hiddenName('../evil.test.js')).toBeUndefined();
    expect(hiddenName('/abs/a.test.js')).toBeUndefined();
    expect(hiddenName('src/notatest.js')).toBeUndefined();
  });
  it('redactHidden removes copied source lines but keeps assertion messages', () => {
    const files = [{ path: 'x', content: "const SECRET_EXPECTATION = require('../src/t1').t1();\n" }];
    const out = redactHidden("  > const SECRET_EXPECTATION = require('../src/t1').t1();\nAssertionError: expected t1() to return 1", files);
    expect(out).not.toContain('SECRET_EXPECTATION');
    expect(out).toContain('expected t1() to return 1');
  });

  it('the tester prompt has the ticket but no repo map or code; the builder gets failure feedback without the test source; nothing hidden is committed', async () => {
    const { f, fake, src } = await rig();
    fake.queueObject({ summary: 'Use node:test.' }); fake.queueObject(spec); fake.queueObject({ tasks: [T('t1')] });
    fake.queueObject(hiddenFor('t1'));
    fake.queueAgent(async (req: any) => { await tool(req, 'write_file').execute({ path: 'src/t1.js', content: 'exports.t1 = () => 2;' }); await tool(req, 'write_file').execute({ path: 'test/own.test.js', content: builderOwnTest('t1') }); return 'DONE'; });
    const prompts: string[] = [];
    fake.queueAgent(async (req: any) => { prompts.push(req.prompt); await tool(req, 'write_file').execute({ path: 'src/t1.js', content: 'exports.t1 = () => 1;' }); return 'DONE'; });
    for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
    const { id, run: r } = await run(f, src);
    expect(r.status).toBe('completed');

    const testerCall = fake.calls.find((c) => c.kind === 'object' && /TASK t1:/.test(c.prompt ?? ''))!;
    expect(testerCall.prompt).toContain('criterion-A');
    expect(testerCall.prompt).not.toContain('Repo map');
    expect(testerCall.prompt).not.toContain('exports.t1');

    expect(prompts[0]).toContain('independent tests');
    expect(prompts[0]).toContain('expected t1() to return 1');
    expect(prompts[0]).not.toContain('SECRET_EXPECTATION');

    const w = f.store.getRun(id)!.workdir;
    expect(existsSync(join(w, 'test/t1.hidden.test.js'))).toBe(false);
    const tracked = (await git(w, ['ls-files'])).split('\n');
    expect(tracked.some((p: string) => p.includes('hidden'))).toBe(false);
    expect(existsSync(join(f.artifacts.dir(id), 'hidden-tests', 't1.json'))).toBe(true);
    expect(f.store.listEvents(id, 0, 10000).some((e) => e.type === 'handoff' && (e.data as any).kind === 'hidden-tests')).toBe(true);
  });

  it('off by default: no tester call, behaviour unchanged', async () => {
    const { f, fake, src } = await rig({ hiddenTests: false });
    fake.queueObject({ summary: 'x' }); fake.queueObject(spec); fake.queueObject({ tasks: [T('t1')] });
    fake.queueAgent(async (req: any) => { await tool(req, 'write_file').execute({ path: 'src/t1.js', content: 'exports.t1 = () => 1;' }); await tool(req, 'write_file').execute({ path: 'test/t1.test.js', content: builderOwnTest('t1') }); return 'DONE'; });
    for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
    const { run: r } = await run(f, src);
    expect(r.status).toBe('completed');
    expect(fake.calls.some((c) => /^TASK t1:/m.test(c.prompt ?? '') && c.kind === 'object')).toBe(false);
  });

  it('a tester that fails or returns junk never blocks the run', async () => {
    const { f, fake, src } = await rig();
    fake.queueObject({ summary: 'x' }); fake.queueObject(spec); fake.queueObject({ tasks: [T('t1')] });
    fake.queueObject({ files: [{ path: '../escape.test.js', content: 'x' }] }); // unusable
    fake.queueAgent(async (req: any) => { await tool(req, 'write_file').execute({ path: 'src/t1.js', content: 'exports.t1 = () => 1;' }); await tool(req, 'write_file').execute({ path: 'test/t1.test.js', content: builderOwnTest('t1') }); return 'DONE'; });
    for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
    const { id, run: r } = await run(f, src);
    expect(r.status).toBe('completed');
    expect(f.store.listEvents(id, 0, 10000).some((e) => e.type === 'tester.skipped')).toBe(true);
  });

  it('parallel tasks each get their own copy, the main tree stays clean, and the final check runs them all', async () => {
    const { f, fake, src } = await rig({ maxParallelTasks: 2 });
    fake.queueObject({ summary: 'x' }); fake.queueObject(spec); fake.queueObject({ tasks: [T('t1'), T('t2')] });
    fake.queueObject(hiddenFor('t1')); fake.queueObject(hiddenFor('t2'));
    for (const id of ['t1', 't2']) fake.queueAgent(async (req: any) => { const me = /^TASK (\S+):/.exec(req.prompt)![1]; await tool(req, 'write_file').execute({ path: `src/${me}.js`, content: `exports.${me} = () => 1;` }); await tool(req, 'write_file').execute({ path: `test/own-${me}.test.js`, content: builderOwnTest(me) }); return 'DONE'; });
    for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
    const { id, run: r } = await run(f, src);
    expect(r.status).toBe('completed');
    const w = f.store.getRun(id)!.workdir;
    expect(readdirSync(join(w, 'test')).some((n) => n.includes('hidden'))).toBe(false);
    const finalVerify = JSON.parse(readFileSync(join(f.artifacts.dir(id), 'verify/final.json'), 'utf8'));
    expect(finalVerify.tests.passed).toBeGreaterThanOrEqual(4); // two hidden + two builder tests
    const ev = f.store.listEvents(id, 0, 10000).filter((e) => e.type === 'verify.result' && (e.data as any).taskId === 'final');
    expect((ev[0].data as any).hiddenFiles).toBe(2);
  });
});
