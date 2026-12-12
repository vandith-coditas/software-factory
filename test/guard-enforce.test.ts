import { describe, it, expect, beforeEach } from 'vitest';
import { z } from 'zod';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../src/config/service';
import { Store } from '../src/store/store';
import { Meter } from '../src/events/bus';
import { Router } from '../src/llm/router';
import { RateLimiter } from '../src/llm/limiter';
import { CapabilityStore } from '../src/llm/caps';
import { FakeBackend } from '../src/llm/fake';
import { RevealModeError } from '../src/llm/guard';
import { createFactory } from '../src/factory';
import { createApp } from '../src/server/app';

const setup = (patch: object) => {
  const dir = mkdtempSync(join(tmpdir(), 'ge-'));
  const config = new ConfigService({ dir, env: {} }); config.patch(patch);
  const store = new Store(join(dir, 'f.db')); const runId = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
  const fake = new FakeBackend(); const noSleep = async () => {};
  const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, noSleep), caps: new CapabilityStore(), sleep: noSleep });
  return { config, router, fake, runId };
};
const q = { providers: { q: { baseUrl: 'https://q.example.org/v1', apiKey: 'k-secret-9' }, cli: { baseUrl: 'claude-cli://local', kind: 'claude-cli' } } };
const schema = z.object({ ok: z.boolean() });

describe('Router in reveal mode', () => {
  it('refuses a Claude role before any backend call', async () => {
    const { router, fake, runId } = setup({ ...q, revealMode: true, models: { default: { provider: 'cli', model: 'sonnet' } } });
    await expect(router.for(runId).object('tester', { label: 'x', system: 's', prompt: 'p', schema })).rejects.toBeInstanceOf(RevealModeError);
    expect(fake.calls).toHaveLength(0);
  });
  it('refuses a Claude fallback even when the primary is fine', async () => {
    const { router, fake, runId } = setup({ ...q, revealMode: true, models: { default: { provider: 'q', model: 'qwen3-coder' } }, fallback: [{ provider: 'cli', model: 'opus' }] });
    fake.queueObject({ ok: true });
    await expect(router.for(runId).object('tester', { label: 'x', system: 's', prompt: 'p', schema })).rejects.toThrow(/Reveal mode refuses cli:opus/);
    expect(fake.calls).toHaveLength(0);
  });
  it('allows Qwen', async () => {
    const { router, fake, runId } = setup({ ...q, revealMode: true, models: { default: { provider: 'q', model: 'qwen3-coder' } } });
    fake.queueObject({ ok: true });
    await expect(router.for(runId).object('tester', { label: 'x', system: 's', prompt: 'p', schema })).resolves.toMatchObject({ data: { ok: true } });
  });
  it('the refusal never contains the key', async () => {
    const { router, runId } = setup({ ...q, revealMode: true, models: { default: { provider: 'q', model: 'claude-3' } } });
    await expect(router.for(runId).object('tester', { label: 'x', system: 's', prompt: 'p', schema })).rejects.toThrow(/^(?!.*k-secret-9)/s);
  });
  it('does nothing when reveal mode is off', async () => {
    const { router, fake, runId } = setup({ ...q, models: { default: { provider: 'cli', model: 'sonnet' } } });
    fake.queueObject({ ok: true });
    await expect(router.for(runId).object('tester', { label: 'x', system: 's', prompt: 'p', schema })).resolves.toBeTruthy();
  });
});

describe('settings API in reveal mode', () => {
  const TOKEN = 'tok-123';
  let f: ReturnType<typeof createFactory>, app: ReturnType<typeof createApp>;
  const H = { 'x-factory-token': TOKEN, 'content-type': 'application/json', host: '127.0.0.1:4317' };
  const call = (method: string, path: string, body?: unknown) => app.request(path, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
  beforeEach(() => {
    const root = mkdtempSync(join(tmpdir(), 'gea-'));
    f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'cfg'), backend: new FakeBackend(), sleep: async () => {}, env: { GROQ_API_KEY: 'gsk_supersecretkey_1234567890' } });
    app = createApp(f, { token: TOKEN });
  });
  it('PATCH revealMode is accepted and GET /api/config reports problems', async () => {
    await call('PUT', '/api/providers/cli', { baseUrl: 'claude-cli://local', kind: 'claude-cli' });
    f.config.patch({ models: { tester: { provider: 'cli', model: 'sonnet' } } });
    expect((await call('PATCH', '/api/config', { revealMode: true })).status).toBe(200);
    const got = await (await call('GET', '/api/config')).json() as any;
    expect(got.reveal.on).toBe(true);
    expect(got.reveal.problems.map((p: any) => p.role)).toContain('tester');
  });
  it('refuses to select or add a Claude model or provider', async () => {
    f.config.patch({ revealMode: true });
    expect((await call('PUT', '/api/providers/cli2', { baseUrl: 'claude-cli://local', kind: 'claude-cli' })).status).toBe(400);
    const res = await call('PUT', '/api/models/builder', { provider: 'openrouter', model: 'anthropic/claude-3-haiku' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/Reveal mode refuses/);
  });
});
