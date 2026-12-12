import { describe, it, expect, afterEach } from 'vitest';
import { z } from 'zod';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../src/config/service';
import { ROLES } from '../src/config/types';
import { Store } from '../src/store/store';
import { Meter } from '../src/events/bus';
import { Router } from '../src/llm/router';
import { RateLimiter } from '../src/llm/limiter';
import { CapabilityStore } from '../src/llm/caps';
import { AiSdkBackend } from '../src/llm/aiBackend';
import { startFakeOpenAI } from './helpers/fakeOpenAI';

type Srv = Awaited<ReturnType<typeof startFakeOpenAI>>;
const servers: Srv[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((s) => s.close())); });
const start = async (script: Parameters<typeof startFakeOpenAI>[0]) => { const s = await startFakeOpenAI(script); servers.push(s); return s; };
const schema = z.object({ ok: z.boolean() });
const ask = (router: Router, runId: string) => router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema });

function setup(urls: Record<string, string>, extra: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rh-'));
  const config = new ConfigService({ dir, env: {} });
  const names = Object.keys(urls);
  config.patch({
    providers: Object.fromEntries(names.map((n) => [n, { baseUrl: urls[n], apiKey: 'k-12345678', kind: 'openai' }])),
    models: Object.fromEntries(ROLES.map((r) => [r, { provider: names[0], model: 'm' }])),
    ...extra,
  });
  const store = new Store(join(dir, 'f.db')); const runId = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
  const noSleep = async () => {};
  const router = new Router({ config, backend: new AiSdkBackend(), meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, noSleep), caps: new CapabilityStore(), sleep: noSleep });
  return { router, runId, store };
}

describe('Router over HTTP (weak-model reliability)', () => {
  it('a schema failure is repaired once with the error shown to the model', async () => {
    const s = await start(({ n }) => ({ message: { content: n === 0 ? '{"ok":"maybe"}' : '{"ok":true}' } }));
    const { router, runId } = setup({ q: s.url });
    expect((await ask(router, runId)).data).toEqual({ ok: true });
    expect(JSON.stringify(s.requests[1].body.messages)).toMatch(/previous output was invalid/);
  });
  it('waits out a provider 429 with retry-after and then succeeds (no fallback configured)', async () => {
    const s = await start(({ n }) => n === 0 ? { status: 429, headers: { 'retry-after': '0.05' }, error: 'Rate limit reached' } : { message: { content: '{"ok":true}' } });
    const { router, runId } = setup({ q: s.url });
    await expect(ask(router, runId)).resolves.toMatchObject({ data: { ok: true } });
    expect(s.requests).toHaveLength(2);
  });
  it('fails over to a second endpoint when the first keeps returning 500', async () => {
    const a = await start(() => ({ status: 500, error: 'boom' }));
    const b = await start(() => ({ message: { content: '{"ok":true}' } }));
    const { router, runId } = setup({ q1: a.url, q2: b.url }, { fallback: [{ provider: 'q2', model: 'm' }] });
    await expect(ask(router, runId)).resolves.toMatchObject({ data: { ok: true } });
    expect(b.requests).toHaveLength(1);
  });
  it('in reveal mode the second endpoint cannot be a Claude one, and no request is sent to either server', async () => {
    const a = await start(() => ({ message: { content: '{"ok":true}' } }));
    const b = await start(() => ({ message: { content: '{"ok":true}' } }));
    const { router, runId } = setup({ q1: a.url, q2: b.url }, { revealMode: true, fallback: [{ provider: 'q2', model: 'claude-3-haiku' }] });
    await expect(ask(router, runId)).rejects.toThrow(/Reveal mode refuses/);
    expect(a.requests.length + b.requests.length).toBe(0);
  });
  it('an agent run completes a tool loop through the Router and meters the usage', async () => {
    const s = await start(({ body }) => body.messages.some((m: any) => m.role === 'tool') ? { message: { content: 'DONE' } } : { message: { tool_calls: [{ id: 'c1', name: 'ping', arguments: '{"value":"x"}' }] } });
    const { router, runId, store } = setup({ q: s.url });
    const seen: string[] = [];
    const r = await router.for(runId).agent('builder', { label: 'x', system: 's', prompt: 'p', maxSteps: 4, tools: [{ name: 'ping', description: 'ping', schema: z.object({ value: z.string() }), execute: async (a: any) => { seen.push(a.value); return 'pong'; } }] });
    expect(r.text).toBe('DONE');
    expect(seen).toEqual(['x']);
    expect(store.meterTotals(runId).calls).toBeGreaterThanOrEqual(1);
  });
});
