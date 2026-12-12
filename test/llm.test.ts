import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ConfigService } from '../src/config/service';
import { Store } from '../src/store/store';
import { Meter } from '../src/events/bus';
import { RateLimiter } from '../src/llm/limiter';
import { FakeBackend } from '../src/llm/fake';
import { CapabilityStore } from '../src/llm/caps';
import { Router } from '../src/llm/router';
import { LlmError, SchemaError, type ToolDef } from '../src/llm/types';
import { extractJson, runTextAgent } from '../src/llm/textAgent';

let dir: string, config: ConfigService, store: Store, fake: FakeBackend, router: Router, runId: string;
const noSleep = async () => {};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'llm-'));
  config = new ConfigService({ dir, env: { GROQ_API_KEY: 'k', OPENROUTER_API_KEY: 'k2' } });
  config.patch({ fallback: [{ provider: 'openrouter', model: 'fb-model' }] });
  store = new Store(join(dir, 'f.db'));
  runId = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
  fake = new FakeBackend();
  router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, noSleep), caps: new CapabilityStore(), sleep: noSleep });
});

const Schema = z.object({ ok: z.boolean() });

describe('RateLimiter', () => {
  it('spaces calls by rpm and honours block()', async () => {
    let now = 1000; const slept: number[] = [];
    const l = new RateLimiter(() => 60, () => now, async (ms) => { slept.push(ms); now += ms; });
    await l.acquire('p'); await l.acquire('p');
    expect(slept).toEqual([1000]);
    l.block('p', 5000);
    await l.acquire('p');
    expect(slept[slept.length - 1]).toBeGreaterThanOrEqual(4000);
  });
});

describe('Router', () => {
  it('returns data and meters usage', async () => {
    fake.queueObject({ ok: true });
    const r = await router.for(runId).object('planner', { label: 'spec', system: 's', prompt: 'p', schema: Schema });
    expect(r.data.ok).toBe(true);
    expect(store.meterTotals(runId).calls).toBe(1);
  });
  it('repairs once after schema error, then succeeds', async () => {
    fake.queueObject({ ok: 'nope' }); fake.queueObject({ ok: true });
    const r = await router.for(runId).object('planner', { label: 'spec', system: 's', prompt: 'p', schema: Schema });
    expect(r.data.ok).toBe(true);
    expect(fake.calls.filter((c) => c.kind === 'object')).toHaveLength(2);
  });
  it('REVIEW FOCUS 1: repeated schema errors fail over, then throw a clear error', async () => {
    for (let i = 0; i < 6; i++) fake.queueObject({ ok: 'nope' });
    await expect(router.for(runId).object('planner', { label: 'spec', system: 's', prompt: 'p', schema: Schema })).rejects.toThrow(/invalid/i);
    expect(new Set(fake.calls.map((c) => c.model))).toEqual(new Set(['openai/gpt-oss-120b', 'fb-model']));
  });
  it('REVIEW FOCUS 2: 429 with retry-after blocks provider and fails over', async () => {
    fake.queueObject(new LlmError('rate limited', 429, 60000));
    fake.queueObject(new LlmError('rate limited', 429, 60000));
    fake.queueObject(new LlmError('rate limited', 429, 60000));
    fake.queueObject({ ok: true }); // served by fallback
    const r = await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema: Schema });
    expect(r.data.ok).toBe(true);
    expect(fake.calls[fake.calls.length - 1].model).toBe('fb-model');
  });
  it('non-retryable 401 skips straight to fallback', async () => {
    fake.queueObject(new LlmError('bad key', 401));
    fake.queueObject({ ok: true });
    await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema: Schema });
    expect(fake.calls.map((c) => c.model)).toEqual(['openai/gpt-oss-120b', 'fb-model']);
  });
  it('picks up a live model switch on the next call', async () => {
    fake.queueObject({ ok: true }); fake.queueObject({ ok: true });
    await router.for(runId).object('builder', { label: 'a', system: 's', prompt: 'p', schema: Schema });
    config.patch({ models: { builder: { provider: 'groq', model: 'openai/gpt-oss-20b' } } });
    await router.for(runId).object('builder', { label: 'b', system: 's', prompt: 'p', schema: Schema });
    expect(fake.calls.map((c) => c.model)).toEqual(['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
  });
  it('uses text-protocol agent when the model lacks native tool calling', async () => {
    const caps = new CapabilityStore();
    caps.set({ provider: 'groq', model: 'openai/gpt-oss-120b' } as any, { toolCalling: false, json: true, probedAt: 1 });
    const r2 = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, noSleep), caps, sleep: noSleep });
    let ran = '';
    const tool: ToolDef = { name: 'echo', description: 'echo', schema: z.object({ v: z.string() }), execute: async (a) => { ran = a.v; return 'ok'; } };
    fake.queueComplete('{"action":"tool","name":"echo","args":{"v":"hi"}}');
    fake.queueComplete('{"action":"final","text":"done"}');
    const out = await r2.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [tool], maxSteps: 5 });
    expect(ran).toBe('hi');
    expect(out.text).toBe('done');
  });
});

describe('text agent', () => {
  it('extracts the first balanced JSON object, ignoring braces in strings', () => {
    expect(extractJson('noise {"a":"}{","b":{"c":1}} tail')).toEqual({ a: '}{', b: { c: 1 } });
    expect(extractJson('no json')).toBeUndefined();
  });
  it('reports invalid tool args back to the model instead of throwing', async () => {
    const tool: ToolDef = { name: 'echo', description: 'e', schema: z.object({ v: z.string() }), execute: async () => 'ok' };
    const replies = ['{"action":"tool","name":"echo","args":{"v":1}}', '{"action":"final","text":"gave up"}'];
    const seen: string[] = [];
    const out = await runTextAgent(async (_s, msgs) => { seen.push(msgs[msgs.length - 1].content); return { text: replies.shift()!, usage: { inputTokens: 1, outputTokens: 1 } }; },
      { system: 's', prompt: 'p', tools: [tool], maxSteps: 4 });
    expect(out.text).toBe('gave up');
    expect(seen.some((m) => m.includes('invalid arguments'))).toBe(true);
  });
});
