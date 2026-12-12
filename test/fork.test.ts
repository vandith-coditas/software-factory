import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { forkRepo } from '../src/work/fork';
import type { Gh } from '../src/tools/gh';
import { createFactory } from '../src/factory';
import { createApp } from '../src/server/app';
import { FakeBackend } from '../src/llm/fake';
import { registerSecret } from '../src/util/scrub';

function fakeGh(o: { login?: string; forkExists?: boolean; authOk?: boolean; forkOk?: boolean } = {}) {
  const calls: string[][] = [];
  const state = { forkExists: o.forkExists ?? false };
  const gh: Gh = {
    async run(_cwd, args) {
      calls.push(args);
      const a = args.join(' ');
      if (a.startsWith('api user')) return o.authOk === false ? { ok: false, out: '', err: 'You are not logged in. token ghp_SECRET0123456789' } : { ok: true, out: o.login ?? 'alice', err: '' };
      if (a.startsWith('repo view')) return state.forkExists ? { ok: true, out: '{"isFork":true}', err: '' } : { ok: false, out: '', err: 'Could not resolve to a Repository' };
      if (a.startsWith('repo fork')) { if (o.forkOk === false) return { ok: false, out: '', err: 'fork failed' }; state.forkExists = true; return { ok: true, out: '', err: '' }; }
      if (a.startsWith('auth setup-git')) return { ok: true, out: '', err: '' };
      return { ok: false, out: '', err: `unexpected: ${a}` };
    },
  };
  return { gh, calls };
}
const reachable = async () => true;

describe('forkRepo', () => {
  it('forks the original into the signed-in account and returns the fork url', async () => {
    const { gh, calls } = fakeGh();
    const r = await forkRepo(gh, 'https://github.com/acme/shop-app.git', { reachable, sleep: async () => {} });
    expect(r).toEqual({ forkUrl: 'https://github.com/alice/shop-app.git', forkSlug: 'alice/shop-app', upstream: 'https://github.com/acme/shop-app' });
    expect(calls.some((c) => c.join(' ').startsWith('repo fork acme/shop-app'))).toBe(true);
    expect(calls.some((c) => c.join(' ').startsWith('auth setup-git'))).toBe(true);
  });
  it('is idempotent: an existing fork is reused and not forked again', async () => {
    const { gh, calls } = fakeGh({ forkExists: true });
    const r = await forkRepo(gh, 'git@github.com:acme/shop-app.git', { reachable, sleep: async () => {} });
    expect(r.forkSlug).toBe('alice/shop-app');
    expect(calls.some((c) => c.join(' ').startsWith('repo fork'))).toBe(false);
  });
  it('refuses a repo that is not on GitHub', async () => {
    await expect(forkRepo(fakeGh().gh, 'C:/work/local-repo', { reachable, sleep: async () => {} })).rejects.toThrow(/GitHub/);
  });
  it('explains a missing gh login without leaking a token', async () => {
    registerSecret('ghp_SECRET0123456789');
    const err = await forkRepo(fakeGh({ authOk: false }).gh, 'https://github.com/acme/x', { reachable, sleep: async () => {} }).then(() => new Error('did not throw'), (e) => e as Error);
    expect(err.message).toMatch(/gh auth login/);
    expect(err.message).not.toContain('ghp_SECRET0123456789');
  });
  it('refuses to fork a repo the signed-in account owns', async () => {
    await expect(forkRepo(fakeGh({ login: 'acme' }).gh, 'https://github.com/acme/x', { reachable, sleep: async () => {} })).rejects.toThrow(/owns/);
  });
  it('fails clearly when the fork never becomes reachable', async () => {
    await expect(forkRepo(fakeGh().gh, 'https://github.com/acme/x', { reachable: async () => false, sleep: async () => {}, attempts: 3 })).rejects.toThrow(/not reachable/);
  });
});

describe('POST /api/projects with fork', () => {
  const TOKEN = 't'; let app: ReturnType<typeof createApp>, f: ReturnType<typeof createFactory>;
  const H = { 'x-factory-token': TOKEN, 'content-type': 'application/json', host: '127.0.0.1:4317' };
  const call = (method: string, path: string, body?: unknown) => app.request(path, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
  beforeEach(() => {
    const root = mkdtempSync(join(tmpdir(), 'fk-'));
    f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'cfg'), backend: new FakeBackend(), sleep: async () => {}, env: {} });
    app = createApp(f, { token: TOKEN, gh: fakeGh().gh, forkDeps: { reachable, sleep: async () => {} } });
  });
  it('creates the project on the fork and points publishing at the fork, never the original', async () => {
    const res = await call('POST', '/api/projects', { repo: 'https://github.com/acme/shop-app', fork: true });
    expect(res.status).toBe(201);
    expect(((await res.json()) as any).repo).toBe('https://github.com/alice/shop-app.git');
    const pub = f.config.get().publish;
    expect(pub).toMatchObject({ enabled: true, mode: 'trunk', upstream: 'https://github.com/acme/shop-app', trunk: 'main' });
  });
  it('rejects fork for a non-GitHub repo with a readable error', async () => {
    const res = await call('POST', '/api/projects', { repo: 'https://example.org/x.git', fork: true });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/GitHub/);
  });
});
