import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { createApp } from '../src/server/app';
import { git } from '../src/tools/git';
import { scrub } from '../src/util/scrub';

const TOKEN = 'tok-123';
let f: ReturnType<typeof createFactory>, app: ReturnType<typeof createApp>, repo: string;
const H = { 'x-factory-token': TOKEN, 'content-type': 'application/json', host: '127.0.0.1:4317' };
const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = H) =>
  app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (r: Response) => r.json() as Promise<any>;
const PW = 'api-secret-password-999';
const ENV = `DB_NAME=factory_test\nDB_USER=app\nDB_PASSWORD=${PW}\nJWT_SECRET=jwt-secret-value-12345\n`;

beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), 'penvapi-'));
  repo = join(root, 'repo'); await git(root, ['init', '-q', repo]);
  f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'cfg'), backend: new FakeBackend(), sleep: async () => {}, env: {} });
  app = createApp(f, { token: TOKEN });
});

const addPaused = async (env?: string) => {
  const r = await call('POST', '/api/projects', { repo, ...(env ? { env } : {}) });
  const p = await json(r); await call('PATCH', `/api/projects/${p.id}`, { paused: true });
  return { res: r, p };
};

describe('project environment api', () => {
  it('stores a pasted env on create and shows only the names', async () => {
    const { res, p } = await addPaused(ENV);
    expect(res.status).toBe(201);
    expect(p.envKeys).toEqual(['DB_NAME', 'DB_PASSWORD', 'DB_USER', 'JWT_SECRET']);
    expect(f.store.getProjectEnv(p.id).DB_NAME).toBe('factory_test');
  });
  it('REVIEW FOCUS 2: no endpoint ever returns a value', async () => {
    const { p } = await addPaused(ENV);
    const bodies = [
      JSON.stringify(p), await (await call('GET', '/api/projects')).text(), await (await call('GET', `/api/projects/${p.id}`)).text(),
      await (await call('GET', `/api/projects/${p.id}/board`)).text(),
      await (await call('PUT', `/api/projects/${p.id}/env`, { text: 'EXTRA=extra-secret-value-1' })).text(),
    ];
    for (const b of bodies) { expect(b).not.toContain(PW); expect(b).not.toContain('jwt-secret-value'); expect(b).not.toContain('extra-secret-value'); expect(b).not.toContain('factory_test'); }
  });
  it('REVIEW FOCUS 3: a bad paste is a 400, creates nothing, and leaves a stored environment untouched', async () => {
    const bad = await call('POST', '/api/projects', { repo, env: 'not an env file' });
    expect(bad.status).toBe(400);
    expect(await json(await call('GET', '/api/projects'))).toHaveLength(0);
    const { p } = await addPaused(ENV);
    const r = await call('PUT', `/api/projects/${p.id}/env`, { text: 'PATH=/evil' });
    expect(r.status).toBe(400);
    expect((await json(r)).error).not.toContain('/evil');
    expect(f.store.getProjectEnv(p.id).DB_PASSWORD).toBe(PW);
  });
  it('PUT merges by default and replaces when asked', async () => {
    const { p } = await addPaused(ENV);
    expect((await json(await call('PUT', `/api/projects/${p.id}/env`, { text: 'DB_NAME=other\nNEW=1' }))).keys).toEqual(['DB_NAME', 'DB_PASSWORD', 'DB_USER', 'JWT_SECRET', 'NEW']);
    expect(f.store.getProjectEnv(p.id).DB_NAME).toBe('other');
    expect((await json(await call('PUT', `/api/projects/${p.id}/env`, { text: 'ONLY=1', replace: true }))).keys).toEqual(['ONLY']);
  });
  it('adding the same repo again with an env merges it into the existing project', async () => {
    const { p } = await addPaused();
    const again = await call('POST', '/api/projects', { repo, env: 'LATE=1' });
    expect(again.status).toBe(200);
    expect(f.store.getProjectEnv(p.id)).toEqual({ LATE: '1' });
  });
  it('404 for an unknown project and 401 without the token', async () => {
    expect((await call('PUT', '/api/projects/nope/env', { text: 'A=1' })).status).toBe(404);
    expect((await call('PUT', '/api/projects/nope/env', { text: 'A=1' }, { host: '127.0.0.1' })).status).toBe(401);
  });
  it('secret-looking values are redacted from then on', async () => {
    await addPaused(ENV);
    expect(scrub(`boom ${PW}`)).not.toContain(PW);
  });
});
