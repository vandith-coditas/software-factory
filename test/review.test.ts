import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../src/config/service';
import { Store } from '../src/store/store';
import { ArtifactStore } from '../src/store/artifacts';
import { EventBus, Meter } from '../src/events/bus';
import { RateLimiter } from '../src/llm/limiter';
import { FakeBackend } from '../src/llm/fake';
import { CapabilityStore } from '../src/llm/caps';
import { Router } from '../src/llm/router';
import { Knowledge } from '../src/knowledge/knowledge';
import { git, headSha } from '../src/tools/git';
import { runReview } from '../src/stages/review';
import { runDeploy } from '../src/stages/deploy';
import { makeTicket } from '../src/stages/feedback';
import type { StageContext } from '../src/stages/context';
import type { Conventions } from '../src/schemas';

let dir: string, work: string, fake: FakeBackend, ctx: StageContext, base: string;
const conv = (cmds: Conventions['commands'] = {}): Conventions => ({ stack: [], packageManager: 'npm', commands: cmds, standardsDocs: [], standardsSummary: '', testLayout: '', packs: [], notes: [] });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rv-')); work = join(dir, 'work'); mkdirSync(work);
  writeFileSync(join(work, 'a.txt'), '1');
  await git(work, ['init', '-q']); await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'init']);
  base = await headSha(work);
  const config = new ConfigService({ dir, env: {} });
  const store = new Store(join(dir, 'f.db')); const run = store.createRun({ repo: '', requirement: 'r', workdir: work, branch: 'b' });
  fake = new FakeBackend();
  const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, async () => {}), caps: new CapabilityStore(), sleep: async () => {} });
  ctx = { runId: run.id, workdir: work, requirement: 'r', llm: router.for(run.id), artifacts: new ArtifactStore(dir), bus: new EventBus(store), store, config, knowledge: new Knowledge(work, '/none') };
});

describe('runReview', () => {
  it('reviews only the diff since the baseline and tells every reviewer to ignore code that was already there', async () => {
    writeFileSync(join(work, 'old.js'), 'OLD_HISTORICAL_LINE\n');
    await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'history']);
    const baseNow = await headSha(work);
    writeFileSync(join(work, 'new.js'), 'NEW_CHANGE_LINE\n');
    await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'change']);
    for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
    await runReview(ctx, conv(), baseNow);
    const prompts = fake.calls.filter((c) => c.kind === 'object').map((c) => c.prompt ?? '');
    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts.every((p) => p.includes('NEW_CHANGE_LINE') && !p.includes('OLD_HISTORICAL_LINE'))).toBe(true);
  });
  it('tells the reviewers the scope in their system prompt', async () => {
    const sys: string[] = [];
    const orig = fake.generateObject.bind(fake);
    fake.generateObject = (async (m: any, req: any) => { sys.push(req.system); return orig(m, req); }) as any;
    writeFileSync(join(work, 'n.js'), 'x\n'); await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'c']);
    for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
    await runReview(ctx, conv(), base);
    expect(sys.length).toBeGreaterThan(0);
    expect(sys.every((x) => /already in the code before this change/.test(x))).toBe(true);
  });

  it('skips the LLM reviewers when a blocking gate fails (fail cheap first)', async () => {
    writeFileSync(join(work, '.env'), 'X=1');
    await git(work, ['add', '-A', '-f']); await git(work, ['commit', '-q', '-m', 'oops']);
    const r = await runReview(ctx, conv(), base);
    expect(r.passed).toBe(false);
    expect(fake.calls.filter((c) => c.kind === 'object')).toHaveLength(0);
    expect(r.gates.find((g) => g.name === 'stray-files')?.passed).toBe(false);
  });
  it('runs code and security review when gates pass; blockers fail the review', async () => {
    writeFileSync(join(work, 'b.txt'), '2'); await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'b']);
    fake.queueObject({ findings: [{ severity: 'info', message: 'fine' }] });
    fake.queueObject({ findings: [{ severity: 'blocker', file: 'b.txt', message: 'SQL injection' }] });
    const r = await runReview(ctx, conv(), base);
    expect(r.findings.map((f) => f.kind)).toEqual(['code', 'security']);
    expect(r.passed).toBe(false);
  });
  it('REVIEW FOCUS 6: reviews a large diff in chunks and names the files it did not review', async () => {
    ctx.config.patch({ limits: { reviewDiffChars: 6000, reviewMaxChunks: 2 } });
    for (const n of ['a', 'b', 'c']) writeFileSync(join(work, `${n}.txt`), `${n}`.repeat(5000));
    await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'big']);
    for (let i = 0; i < 4; i++) fake.queueObject({ findings: [] }); // 2 chunks x (code, security); no rules, so no standards pass
    const r = await runReview(ctx, conv(), base);
    const note = r.findings.find((f) => f.message.startsWith('Not reviewed'));
    expect(note).toMatchObject({ severity: 'info' });
    expect(note!.message).toContain('c.txt');
    expect(r.passed).toBe(true);
  });
});

describe('runDeploy', () => {
  it('reports not verified when there is no start command', async () => {
    const d = await runDeploy(ctx, conv());
    expect(d).toMatchObject({ ok: true, verified: false });
  });
  it('starts the app on a free port, smoke tests it, and stops it', async () => {
    writeFileSync(join(work, 'server.js'), "require('http').createServer((q,s)=>{s.end('ok')}).listen(process.env.PORT);");
    const d = await runDeploy(ctx, conv({ start: 'node server.js' }));
    expect(d).toMatchObject({ ok: true, verified: true });
  });
  it('starts the app with the project environment', async () => {
    writeFileSync(join(work, 'needsenv.js'), "if (process.env.DB_NAME !== 'factory_test') { console.error('ZodError: DB_NAME missing'); process.exit(1); } require('http').createServer((q,s)=>s.end('ok')).listen(process.env.PORT);");
    const without = await runDeploy(ctx, conv({ start: 'node needsenv.js' }));
    expect(without).toMatchObject({ ok: true, verified: false }); // needs configuration, not a failure
    ctx.env = { DB_NAME: 'factory_test' };
    const withEnv = await runDeploy(ctx, conv({ start: 'node needsenv.js' }));
    expect(withEnv).toMatchObject({ ok: true, verified: true });
  });
  it('fails when the app does not respond', async () => {
    ctx.config.patch({ deploy: { startTimeoutSec: 2 } });
    writeFileSync(join(work, 'dead.js'), 'setTimeout(()=>{}, 20000)');
    const d = await runDeploy(ctx, conv({ start: 'node dead.js' }));
    expect(d.ok).toBe(false);
  });
  it('REVIEW FOCUS 5: an app that crashes at startup fails at once with its own output', async () => {
    writeFileSync(join(work, 'crash.js'), "console.error('SyntaxError: Unexpected token }'); process.exit(3);");
    const t0 = Date.now();
    const d = await runDeploy(ctx, conv({ start: 'node crash.js' }));
    expect(Date.now() - t0).toBeLessThan(8000); // not the 30 s timeout
    expect(d).toMatchObject({ ok: false, verified: true });
    expect(d.detail).toContain('exited with code 3');
    expect(d.detail).toContain('SyntaxError: Unexpected token }');
  });
  it('reports "not verified", not a failure, when the app needs configuration or services', async () => {
    writeFileSync(join(work, 'needs.js'), "console.error('ZodError: [{ \"path\": [\"DB_NAME\"], \"received\": \"undefined\" }]'); process.exit(1);");
    const d = await runDeploy(ctx, conv({ start: 'node needs.js' }));
    expect(d).toMatchObject({ ok: true, verified: false });
    expect(d.detail).toContain('needs configuration or services');
    expect(d.detail).toContain('DB_NAME');
  });
  it('keeps secrets out of the detail', async () => {
    writeFileSync(join(work, 'leak.js'), "console.error('boom key=gsk_abcdefghijklmnopqrstuvwxyz123456'); process.exit(2);");
    const d = await runDeploy(ctx, conv({ start: 'node leak.js' }));
    expect(d.detail).not.toContain('gsk_abcdefghijklmnop');
  });
});

describe('makeTicket', () => {
  it('writes a ticket artifact and emits an event', () => {
    const t = makeTicket(ctx, { source: 'task', title: 'Fix t1', description: 'tests failing' });
    expect(readdirSync(join(ctx.artifacts.dir(ctx.runId), 'tickets'))).toContain(`${t.id}.json`);
    expect(ctx.store.listEvents(ctx.runId).some((e) => e.type === 'ticket.created')).toBe(true);
  });
});
