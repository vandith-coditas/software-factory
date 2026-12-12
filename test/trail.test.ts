import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { exportTrail, findSecrets, TrailError } from '../src/trail/export';
import { renderFactoryMd } from '../src/trail/factoryMd';
import { git } from '../src/tools/git';
import { registerSecret } from '../src/util/scrub';

let root: string, f: ReturnType<typeof createFactory>, workdir: string, runId: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'tr-'));
  f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'cfg'), backend: new FakeBackend(), sleep: async () => {}, env: {} });
  workdir = join(root, 'repo'); mkdirSync(workdir);
  await execa('git', ['init', '-q', workdir]);
  writeFileSync(join(workdir, 'README.md'), '# Shop\n\nA shop.\n'); writeFileSync(join(workdir, 'app.ts'), 'export {}\n');
  await git(workdir, ['add', '-A']); await git(workdir, ['commit', '-q', '-m', 'init']);
  runId = f.store.createRun({ repo: 'https://github.com/alice/shop.git', requirement: 'Add a load planner', workdir, branch: 'factory/x' }).id;
  f.artifacts.write(runId, 'plan.json', { tasks: [{ id: 't1', title: 'Planner API', description: 'd', status: 'done', dependsOn: [] }, { id: 't2', title: 'Planner UI', description: 'd', status: 'failed', note: 'could not render', dependsOn: [] }] });
  f.artifacts.write(runId, 'spec.json', { title: 'Load planner', summary: 'Plan tank loads per voyage.' });
  f.artifacts.write(runId, 'conventions.json', { commands: { test: 'pnpm test', build: 'pnpm build' } });
  f.artifacts.write(runId, 'verify/final.json', { taskId: 'final', passed: true, steps: [{ name: 'tests', command: 'pnpm test', ok: true, output: '' }], notVerified: [], verified: true, tests: { passed: 41, failed: 0 } });
  f.artifacts.write(runId, 'review.json', { gates: [{ name: 'secrets', blocking: true, passed: true, verified: true, detail: 'ok' }], findings: [], passed: true });
  f.store.addAssumption(runId, { what: 'Voyages are in metric tonnes', why: 'The spec is silent on units', alternative: 'short tons', reverse: 'change the unit constant' });
  const esc = f.store.addEscalation(runId, { taskId: 't2', kind: 'unclear', reason: 'Which chart library?' }); f.store.answerEscalation(esc, 'Use the existing one');
  f.store.addHumanInput(runId, 'escalation_answer', 'Use the existing one');
  f.store.addMeter({ runId, role: 'builder', provider: 'shared-qwen', model: 'qwen3-coder', label: 'x', inputTokens: 1000, outputTokens: 200, ms: 5 });
  f.bus.emit(runId, 'handoff', { from: 'planner', to: 'builder', kind: 'prompt', summary: 'Prompt for t1', taskId: 't1', blob: f.blobs.put(runId, 'PROMPT BODY for t1') });
  f.bus.emit(runId, 'handoff', { from: 'tester', to: 'verify', kind: 'hidden-tests', summary: 'hidden', taskId: 't1', blob: f.blobs.put(runId, 'SECRET HIDDEN TEST CODE') });
});

describe('exportTrail', () => {
  it('writes factory-logs, FACTORY.md and a README block, and commits them as the factory', async () => {
    const r = await exportTrail(f, f.store.getRun(runId)!);
    expect(r.commit).toBeTruthy();
    expect(existsSync(join(workdir, 'FACTORY.md'))).toBe(true);
    expect(existsSync(join(workdir, 'factory-logs', runId, 'summary.json'))).toBe(true);
    const readme = readFileSync(join(workdir, 'README.md'), 'utf8');
    expect(readme).toContain('# Shop'); expect(readme).toContain('<!-- factory:begin -->'); expect(readme).toContain('Load planner');
    expect(await git(workdir, ['log', '-1', '--format=%an'])).toBe('software-factory');
    expect(readFileSync(join(workdir, 'factory-logs', runId, 'prompts', 't1.md'), 'utf8')).toContain('PROMPT BODY for t1');
  });
  it('FACTORY.md explains the stages, testing, decisions and where it got stuck', async () => {
    await exportTrail(f, f.store.getRun(runId)!);
    const md = readFileSync(join(workdir, 'FACTORY.md'), 'utf8');
    for (const h of ['How the factory works', 'How it tested its own work', 'Decisions and assumptions', 'Where it got stuck']) expect(md).toContain(h);
    expect(md).toContain('Voyages are in metric tonnes'); expect(md).toContain('Which chart library?'); expect(md).toContain('Use the existing one'); expect(md).toContain('41');
    expect(md.split('\n').length).toBeLessThan(140);
  });
  it('never exports hidden tests', async () => {
    await exportTrail(f, f.store.getRun(runId)!);
    const all = await git(workdir, ['grep', '-l', 'SECRET HIDDEN TEST CODE']).catch(() => '');
    expect(all).toBe('');
  });
  it('is idempotent: a second export changes nothing and makes no commit', async () => {
    await exportTrail(f, f.store.getRun(runId)!);
    const head = await git(workdir, ['rev-parse', 'HEAD']);
    const again = await exportTrail(f, f.store.getRun(runId)!);
    expect(again.commit).toBeNull(); expect(await git(workdir, ['rev-parse', 'HEAD'])).toBe(head);
  });
  it('touches only factory-logs, FACTORY.md and README.md, and leaves feature changes uncommitted', async () => {
    writeFileSync(join(workdir, 'app.ts'), 'export const x = 1\n');
    await exportTrail(f, f.store.getRun(runId)!);
    const files = (await git(workdir, ['show', '--name-only', '--format=', 'HEAD'])).split('\n').filter(Boolean);
    expect(files.every((p) => p === 'FACTORY.md' || p === 'README.md' || p.startsWith('factory-logs/'))).toBe(true);
    expect((await git(workdir, ['status', '--porcelain'])).trim()).toContain('app.ts');
  });
  it('removes planted keys and fails the export if one survives', async () => {
    registerSecret('qk-planted-secret-123');
    f.bus.emit(runId, 'handoff', { from: 'planner', to: 'builder', kind: 'prompt', summary: 'Prompt for t1 qk-planted-secret-123', taskId: 't1', blob: f.blobs.put(runId, 'key=qk-planted-secret-123') });
    await exportTrail(f, f.store.getRun(runId)!);
    expect((await git(workdir, ['grep', '-c', 'qk-planted-secret-123']).catch(() => '')).trim()).toBe('');
    expect(findSecrets('Authorization: Bearer abcdefghijklmnopqrstuvwx')).toBeTruthy();
    expect(findSecrets('ghp_abcdefghijklmnopqrstuvwxyz0123456789')).toBeTruthy();
    expect(findSecrets('nothing to see here')).toBeUndefined();
  });
  it('a key-shaped string in the run blocks the export with a TrailError and nothing is committed', async () => {
    f.artifacts.write(runId, 'spec.json', { title: 'Planner aws key AKIAABCDEFGHIJKLMNOP leaked', summary: 's' });
    const head = await git(workdir, ['rev-parse', 'HEAD']);
    await expect(exportTrail(f, f.store.getRun(runId)!)).rejects.toBeInstanceOf(TrailError);
    expect(await git(workdir, ['rev-parse', 'HEAD'])).toBe(head);
    expect(existsSync(join(workdir, 'FACTORY.md'))).toBe(false);
  });
});

describe('renderFactoryMd', () => {
  it('lists every run found in the summaries', () => {
    const md = renderFactoryMd([{ runId: 'a1', requirement: 'First', status: 'completed', tasks: [], tests: { passed: 3, failed: 0 }, assumptions: [], escalations: [], humanInputs: [], models: [], stages: ['discover', 'build'], gates: [], testCommands: [] } as any, { runId: 'b2', requirement: 'Second', status: 'completed_with_issues', tasks: [], tests: { passed: 1, failed: 1 }, assumptions: [], escalations: [], humanInputs: [], models: [], stages: ['discover', 'build'], gates: [], testCommands: [] } as any]);
    expect(md).toContain('a1'); expect(md).toContain('b2'); expect(md).toContain('completed_with_issues');
  });
});
