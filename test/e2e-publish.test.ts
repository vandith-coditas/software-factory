import { describe, it, expect, beforeEach, vi } from 'vitest';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { git } from '../src/tools/git';

vi.setConfig({ testTimeout: 120_000 });
const sh = (cwd: string, args: string[]) => execa('git', args, { cwd }).then((r) => r.stdout.trim());
const tool = (req: any, n: string) => req.tools.find((x: any) => x.name === n);

let fork: string, state: string, fake: FakeBackend, f: ReturnType<typeof createFactory>;
beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), 'e2ep-'));
  const src = join(root, 'src'); fork = join(root, 'fork.git'); state = join(root, 'state');
  cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
  await git(src, ['init', '-q', '-b', 'main']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);
  await execa('git', ['clone', '-q', '--bare', src, fork]);
  fake = new FakeBackend();
  f = createFactory({ stateDir: state, configDir: state, backend: fake, sleep: async () => {}, env: {} });
});

describe('publishing a completed run to the fork', () => {
  it('pushes the branch, advances main and tags v0.1.0, and reports it', async () => {
    f.config.patch({ publish: { enabled: true } });
    fake.queueObject({ summary: 'Use node:test.' });
    fake.queueObject({ goal: 'Add mul', userStories: [], acceptanceCriteria: ['mul(2,3)=6'], outOfScope: [], assumptions: [] });
    fake.queueObject({ tasks: [{ id: 't1', title: 'Task t1', description: 'do', files: ['src/mul.js'], dependsOn: [], test: 'test/mul.test.js', acceptance: 'tests pass' }] });
    fake.queueAgent(async (req: any) => {
      await tool(req, 'write_file').execute({ path: 'src/mul.js', content: 'exports.mul = (a, b) => a * b;' });
      await tool(req, 'write_file').execute({ path: 'test/mul.test.js', content: "const t=require('node:test');const a=require('node:assert');t('mul',()=>a.equal(require('../src/mul').mul(2,3),6));" });
      return 'DONE';
    });
    fake.queueObject({ findings: [] }); fake.queueObject({ findings: [] });
    const id = await f.runner.createRun({ repo: fork, requirement: 'add a multiply function' });
    const run = await f.runner.execute(id);
    expect(run.status).toBe('completed');
    expect(await sh(fork, ['rev-parse', 'main'])).toBe(await sh(run.workdir, ['rev-parse', 'HEAD']));
    expect(await sh(fork, ['tag', '--list'])).toBe('v0.1.0');
    expect(await sh(fork, ['show', 'main:FACTORY.md'])).toContain('How the factory works'); // the trail is on main
    expect(await sh(fork, ['show', 'main:README.md'])).toContain('factory:begin');
    expect(await sh(fork, ['ls-tree', '-r', '--name-only', 'main'])).toMatch(/factory-logs\/[^/]+\/summary\.json/);
    expect(await sh(fork, ['log', '-1', '--format=%an', 'main'])).toBe('software-factory');
    expect(await sh(fork, ['branch', '--list', run.branch])).toContain(run.branch);
    const report = JSON.parse(readFileSync(join(f.artifacts.dir(id), 'report.json'), 'utf8'));
    expect(report.publish).toMatchObject({ branch: run.branch, tag: 'v0.1.0', skipped: [] });
  });
});
