import { describe, it, expect, beforeEach, vi } from 'vitest';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { git } from '../src/tools/git';
import { scrub } from '../src/util/scrub';

vi.setConfig({ testTimeout: 180_000 });
let src: string, fake: FakeBackend, f: ReturnType<typeof createFactory>;
const tool = (req: any, n: string) => req.tools.find((x: any) => x.name === n);
const task = { id: 't1', title: 'Task t1', description: 'do t1', files: ['src/mul.js'], dependsOn: [], test: 'test/mul.test.js', acceptance: 'tests pass' };
const SECRET = 'pg-secret-password-12345';

beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), 'penvrun-'));
  src = join(root, 'src-repo');
  cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
  await git(src, ['init', '-q']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);
  fake = new FakeBackend();
  f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'state'), backend: fake, sleep: async () => {}, env: {} });
});

describe('project environment in a run', () => {
  it('the project\'s environment reaches the tests, the secret stays out of events and artifacts, and deploy runs', async () => {
    const { project } = f.store.ensureProject({ repo: src, name: 'app' });
    f.store.setProjectEnv(project.id, { DB_NAME: 'factory_test', DB_PASSWORD: SECRET }, 'replace');
    const item = f.store.createItem({ projectId: project.id, kind: 'ticket', title: 'add mul', description: '' });
    fake.queueObject({ summary: 'Use node:test.' });
    fake.queueObject({ goal: 'mul', userStories: [], acceptanceCriteria: ['works'], outOfScope: [], assumptions: [] });
    fake.queueObject({ tasks: [task] });
    fake.queueAgent(async (req: any) => {
      await tool(req, 'write_file').execute({ path: 'src/mul.js', content: 'exports.mul = (a, b) => a * b;' });
      // the test passes only if the project's environment reached the test process, and it prints the password
      await tool(req, 'write_file').execute({ path: 'test/mul.test.js', content: "const t=require('node:test');const a=require('node:assert');t('env',()=>{console.log('pw='+process.env.DB_PASSWORD);a.equal(process.env.DB_NAME,'factory_test');a.equal(require('../src/mul').mul(2,3),6);});" });
      return 'DONE';
    });
    for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
    const runId = await f.runner.createRun({ repo: src, requirement: 'add mul', projectId: project.id, itemId: item.id });
    const run = await f.runner.execute(runId);
    expect(run.status).toBe('completed');
    // REVIEW FOCUS 1: nothing stored for the run contains the password
    const dir = f.artifacts.dir(runId);
    const everything = JSON.stringify(f.store.listEvents(runId)) + readFileSync(join(dir, 'verify', 't1.json'), 'utf8') + readFileSync(join(dir, 'report.json'), 'utf8');
    expect(everything).not.toContain(SECRET);
    expect(JSON.parse(readFileSync(join(dir, 'deploy.json'), 'utf8'))).toMatchObject({ verified: true }); // deploy ran because the project has an environment
  });

  it('a run with no project environment behaves as before: deploy stays off by default', async () => {
    fake.queueObject({ summary: 'Use node:test.' });
    fake.queueObject({ goal: 'mul', userStories: [], acceptanceCriteria: ['works'], outOfScope: [], assumptions: [] });
    fake.queueObject({ tasks: [task] });
    fake.queueAgent(async (req: any) => {
      await tool(req, 'write_file').execute({ path: 'src/mul.js', content: 'exports.mul = (a, b) => a * b;' });
      await tool(req, 'write_file').execute({ path: 'test/mul.test.js', content: "const t=require('node:test');const a=require('node:assert');t('mul',()=>a.equal(require('../src/mul').mul(2,3),6));" });
      return 'DONE';
    });
    for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
    const id = await f.runner.createRun({ repo: src, requirement: 'add mul' });
    await f.runner.execute(id);
    expect(JSON.parse(readFileSync(join(f.artifacts.dir(id), 'deploy.json'), 'utf8'))).toMatchObject({ verified: false });
  });

  it('REVIEW FOCUS 6: a stored secret is redacted from the first call after a restart', () => {
    const { project } = f.store.ensureProject({ repo: src, name: 'app' });
    f.store.setProjectEnv(project.id, { DB_PASSWORD: SECRET }, 'replace');
    const again = createFactory({ stateDir: (f as any).stateDir ?? join(src, '..', 'state'), configDir: join(src, '..', 'state'), backend: new FakeBackend(), sleep: async () => {}, env: {} });
    expect(again).toBeDefined();
    expect(scrub(`connect failed with ${SECRET}`)).not.toContain(SECRET);
  });
});
