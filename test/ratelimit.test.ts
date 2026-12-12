import { describe, it, expect } from 'vitest';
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
import { LlmError } from '../src/llm/types';
import { parseRetryAfter } from '../src/llm/aiBackend';

describe('parseRetryAfter', () => {
  it('reads the wait out of provider error text', () => {
    expect(parseRetryAfter('Rate limit reached ... Please try again in 9.3225s. Need more tokens?')).toBe(9323);
    expect(parseRetryAfter('try again in 1m2.5s')).toBe(62500);
    expect(parseRetryAfter('Please try again in 250ms')).toBe(250);
    expect(parseRetryAfter('something else')).toBeUndefined();
  });
});

describe('rate limits with no fallback', () => {
  it('waits out several 429s on the same model instead of failing the run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rl-'));
    const config = new ConfigService({ dir, env: { GROQ_API_KEY: 'k' } });
    const store = new Store(join(dir, 'f.db'));
    const runId = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
    const fake = new FakeBackend();
    const waits: number[] = [];
    const sleep = async (ms: number) => { waits.push(ms); };
    const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, sleep), caps: new CapabilityStore(), sleep });
    for (let i = 0; i < 6; i++) fake.queueObject(new LlmError('Rate limit reached. try again in 9s', 429, 9000));
    fake.queueObject({ ok: true });
    const r = await router.for(runId).object('builder', { label: 'build.t1', system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }) });
    expect(r.data.ok).toBe(true);
    expect(fake.calls).toHaveLength(7);
    expect(Math.max(...waits)).toBeGreaterThanOrEqual(9000); // honoured the provider's wait
  });
  it('still gives up eventually if the provider never recovers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rl-'));
    const config = new ConfigService({ dir, env: { GROQ_API_KEY: 'k' } });
    const store = new Store(join(dir, 'f.db'));
    const runId = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
    const fake = new FakeBackend();
    const sleep = async () => {};
    const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, sleep), caps: new CapabilityStore(), sleep });
    for (let i = 0; i < 40; i++) fake.queueObject(new LlmError('Rate limit reached', 429, 1000));
    await expect(router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }) })).rejects.toThrow(/Rate limit/);
    expect(fake.calls.length).toBeLessThan(40);
  });
});
