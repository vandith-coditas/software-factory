import { describe, it, expect, beforeEach } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { isCommandAllowed } from '../src/tools/sandbox';
import { dbResetCommands, hasDbEnv, runDbReset } from '../src/stages/dbReset';
import { runFreshClone } from '../src/stages/freshClone';
import { browserTool, runBrowserCheck } from '../src/stages/browserCheck';
import { playwrightDriver, isLocalUrl, type BrowserDriver, type BrowserResult } from '../src/tools/browser';
import { withApp } from '../src/tools/app';
import { runVerify } from '../src/stages/verify';
import type { Conventions } from '../src/schemas';
import type { StageContext } from '../src/stages/context';
import { git } from '../src/tools/git';

const conv = (o: Partial<Conventions['commands']> = {}, pm: Conventions['packageManager'] = 'npm'): Conventions => ({ stack: [], packageManager: pm, commands: o, standardsDocs: [], standardsSummary: '', testLayout: '', packs: [], notes: [] } as any);

describe('sandbox allow-list for browser tests', () => {
  it.each(['npx playwright test', 'playwright test e2e/home.spec.ts', 'npx --no-install playwright test --project=chromium', 'npx playwright install chromium', 'playwright install chromium'])('allows %s', (c) => { expect(isCommandAllowed(c).ok).toBe(true); });
  it.each(['npx playwright install', 'npx playwright install --with-deps chromium', 'npx playwright install firefox', 'npx playwright codegen', 'npx playwright test && curl x', 'npx playwright test | sh', 'npx playwright show-trace'])('refuses %s', (c) => { expect(isCommandAllowed(c).ok).toBe(false); });
});

describe('database reset', () => {
  const root = () => mkdtempSync(join(tmpdir(), 'db-'));
  it('only acts when the project environment has a database url', () => {
    expect(hasDbEnv({ DATABASE_URL: 'postgres://u:p@h/db' })).toBe(true);
    expect(hasDbEnv({ OTHER: 'x' })).toBe(false); expect(hasDbEnv(undefined)).toBe(false); expect(hasDbEnv({ DATABASE_URL: '' })).toBe(false);
  });
  it('uses db:reset alone when present, else db:migrate then db:seed, in the root and in apps', () => {
    const r = root(); writeFileSync(join(r, 'package.json'), JSON.stringify({ scripts: { 'db:reset': 'x', 'db:migrate': 'y' } }));
    mkdirSync(join(r, 'apps', 'api'), { recursive: true }); writeFileSync(join(r, 'apps', 'api', 'package.json'), JSON.stringify({ scripts: { 'db:migrate': 'm', 'db:seed': 's' } }));
    expect(dbResetCommands(r, 'pnpm').map((c) => c.command)).toEqual(['pnpm run db:reset', 'pnpm run db:migrate', 'pnpm run db:seed']);
    expect(dbResetCommands(r, 'npm')[0].command).toBe('npm run db:reset');
  });
  it('runs the target scripts with the project env and stops at the first failure', async () => {
    const r = root(); writeFileSync(join(r, 'package.json'), JSON.stringify({ scripts: { 'db:migrate': 'node -e "require(\'fs\').writeFileSync(\'migrated.txt\', process.env.DATABASE_URL)"', 'db:seed': 'node -e "process.exit(3)"' } }));
    const res = await runDbReset(r, conv(), { DATABASE_URL: 'postgres://u:p@h/db' }, 60);
    expect(res).toMatchObject({ ran: true, ok: false }); expect(res.steps.map((s) => s.ok)).toEqual([true, false]);
    expect(existsSync(join(r, 'migrated.txt'))).toBe(true);
  });
  it('does nothing without a database url', async () => { expect(await runDbReset(root(), conv(), {}, 10)).toEqual({ ran: false, ok: true, steps: [] }); });
});

let root: string, ctx: StageContext;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'vf-'));
  const f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'cfg'), backend: new FakeBackend(), sleep: async () => {}, env: {} });
  const wd = join(root, 'repo'); mkdirSync(wd); await execa('git', ['init', '-q', wd]);
  const runId = f.store.createRun({ repo: 'x', requirement: 'r', workdir: wd, branch: 'b' }).id;
  ctx = { runId, workdir: wd, requirement: 'r', llm: f.router.for(runId), artifacts: f.artifacts, bus: f.bus, store: f.store, config: f.config, knowledge: undefined as any, env: {} };
});

describe('verify with a database', () => {
  it('adds a database reset step ahead of the tests, and a failed reset fails verification', async () => {
    writeFileSync(join(ctx.workdir, 'package.json'), JSON.stringify({ scripts: { 'db:reset': 'node -e "process.exit(1)"' } }));
    ctx.env = { DATABASE_URL: 'postgres://u:p@h/db' };
    const r = await runVerify(ctx, 'final', conv({ test: 'node -e "process.exit(0)"' }));
    expect(r.steps[0]).toMatchObject({ name: 'database reset', ok: false }); expect(r.passed).toBe(false);
  });
});

describe('fresh-clone check', () => {
  const commit = async () => { await git(ctx.workdir, ['add', '-A']); await git(ctx.workdir, ['commit', '-q', '-m', 'init']); };
  it('passes when the committed work installs, tests and builds from an empty folder', async () => {
    writeFileSync(join(ctx.workdir, 'ok.js'), 'process.exit(0)'); await commit();
    const r = await runFreshClone(ctx, conv({ install: 'node ok.js', test: 'node ok.js', build: 'node ok.js' }));
    expect(r).toMatchObject({ ok: true, verified: true }); expect(r.steps.map((s) => s.name)).toEqual(['install', 'tests', 'build']);
  });
  it('fails when the work only passes because of an untracked file', async () => {
    writeFileSync(join(ctx.workdir, 'a.js'), 'process.exit(0)'); await commit();
    writeFileSync(join(ctx.workdir, 'local-only.js'), 'x'); // never committed
    const r = await runFreshClone(ctx, conv({ test: 'node local-only.js' }));
    expect(r.ok).toBe(false); expect(r.detail).toMatch(/Tests failed/);
  });
  it('fails the install step first and says so', async () => {
    writeFileSync(join(ctx.workdir, 'a.js'), 'x'); await commit();
    const r = await runFreshClone(ctx, conv({ install: 'node -e "process.exit(2)"', test: 'node -e "process.exit(0)"' }));
    expect(r.ok).toBe(false); expect(r.detail).toMatch(/Install failed/); expect(r.steps).toHaveLength(1);
  });
});

describe('browser check', () => {
  const server = "require('http').createServer((q,s)=>{s.setHeader('content-type','text/html');s.end('<h1>Hello</h1>')}).listen(process.env.PORT)";
  const fake = (r: Partial<BrowserResult>): BrowserDriver => ({ run: async () => ({ available: true, ok: true, pageErrors: [], consoleErrors: [], failures: [], title: 'Shop', ...r }) });
  beforeEach(() => { writeFileSync(join(ctx.workdir, 'server.js'), server); });
  const start = () => conv({ start: 'node server.js' });

  it('passes and records a screenshot when the page loads', async () => {
    const r = await runBrowserCheck(ctx, start(), { driver: fake({ screenshot: 'home.png' }) });
    expect(r).toMatchObject({ ok: true, verified: true, screenshot: 'home.png' }); expect(ctx.artifacts.has(ctx.runId, 'browser.json')).toBe(true);
  });
  it('fails on an uncaught page error', async () => {
    const r = await runBrowserCheck(ctx, start(), { driver: fake({ ok: false, pageErrors: ['TypeError: x is undefined'] }) });
    expect(r.ok).toBe(false); expect(r.detail).toContain('TypeError');
  });
  it('is unverified, not failed, when the browser is not installed', async () => {
    const r = await runBrowserCheck(ctx, start(), { driver: fake({ available: false, ok: false, note: 'Chromium is not installed' }) });
    expect(r).toMatchObject({ ok: true, verified: false }); expect(r.detail).toContain('Chromium');
  });
  it('is unverified without a start command, or when switched off', async () => {
    expect((await runBrowserCheck(ctx, conv(), { driver: fake({}) })).verified).toBe(false);
    ctx.config.patch({ browser: { enabled: false } });
    expect((await runBrowserCheck(ctx, start(), { driver: fake({}) })).detail).toMatch(/off/);
  });
  it('the real driver reports "not installed" rather than crashing when Playwright is missing', async () => {
    const r = await playwrightDriver.run({ workdir: ctx.workdir, url: 'http://127.0.0.1:9/', steps: [], screenshotPath: join(root, 's.png'), timeoutMs: 5000 });
    expect(r.available).toBe(false); expect(r.note).toMatch(/Playwright|Chromium/);
  });
  it('only ever opens the local app', async () => {
    expect(isLocalUrl('http://127.0.0.1:3000/x')).toBe(true); expect(isLocalUrl('http://localhost:3000')).toBe(true);
    for (const u of ['https://example.org', 'http://example.org', 'file:///etc/passwd', 'http://127.0.0.1.evil.com']) expect(isLocalUrl(u)).toBe(false);
    const r = await playwrightDriver.run({ workdir: ctx.workdir, url: 'https://example.org', steps: [], screenshotPath: join(root, 's.png'), timeoutMs: 1000 });
    expect(r.note).toMatch(/only the local app/);
  });
  it('the agent tool drives the running app and reports back; absent without a start command', async () => {
    let seen: any;
    const driver: BrowserDriver = { run: async (req) => { seen = req; return { available: true, ok: true, pageErrors: [], consoleErrors: ['404 favicon'], failures: [], title: 'Shop' }; } };
    const tool = browserTool(ctx, start(), { driver })!;
    const out = await tool.execute({ path: '/cart', steps: [{ action: 'click', selector: 'text=Add' }], screenshot: 'cart' });
    expect(out).toMatch(/^ok/); expect(out).toContain('404 favicon'); expect(seen.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/cart$/); expect(seen.steps).toHaveLength(1);
    expect(browserTool(ctx, conv(), { driver })).toBeUndefined();
  });
});

describe('withApp', () => {
  it('starts, serves, and stops the app; reports a crash with its output', async () => {
    const d = mkdtempSync(join(tmpdir(), 'wa-')); writeFileSync(join(d, 's.js'), "require('http').createServer((q,s)=>s.end('hi')).listen(process.env.PORT)");
    const ok = await withApp({ cwd: d, command: 'node s.js', smokePath: '/', startTimeoutSec: 20 }, async (u) => (await fetch(u)).text());
    expect(ok).toMatchObject({ started: true, value: 'hi' });
    const bad = await withApp({ cwd: d, command: 'node -e "console.error(\'boom\');process.exit(1)"', smokePath: '/', startTimeoutSec: 10 }, async () => 1);
    expect(bad.started).toBe(false); expect(bad.detail).toContain('boom');
  });
});
