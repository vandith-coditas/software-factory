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

const schema = z.object({ ok: z.boolean() });
function setup(tpm?: number, opts: { autoProbe?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rp-'));
  const config = new ConfigService({ dir, env: { GROQ_API_KEY: 'k' } });
  if (tpm) config.patch({ limits: { tokensPerMinute: tpm } });
  const store = new Store(join(dir, 'f.db'));
  const runId = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
  const fake = new FakeBackend();
  let now = 0; const sleeps: number[] = [];
  const sleep = async (ms: number) => { sleeps.push(ms); now += ms; };
  const events: { type: string; data: any }[] = [];
  const caps = new CapabilityStore();
  const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, () => now, sleep), caps, sleep, autoProbe: opts.autoProbe, emit: (_r, type, data) => events.push({ type, data }) });
  return { router, fake, runId, sleeps, events, caps, config };
}

describe('pacing before the call', () => {
  it('waits for room using the real usage of the previous call, and says so', async () => {
    const { router, fake, runId, sleeps, events } = setup(1000);
    fake.usage = { inputTokens: 800, outputTokens: 0 };
    fake.queueObject({ ok: true }); fake.queueObject({ ok: true });
    const llm = router.for(runId);
    await llm.object('builder', { label: 'spec', system: 's', prompt: 'p', schema });
    await llm.object('builder', { label: 'spec', system: 's', prompt: 'p', schema });
    expect(sleeps.some((ms) => ms >= 1000)).toBe(true);
    expect(events.find((e) => e.type === 'llm.rate_limited')?.data).toMatchObject({ reason: 'pacing', label: 'spec' });
  });
  it('does not wait when no limit is known', async () => {
    const { router, fake, runId, sleeps } = setup();
    fake.queueObject({ ok: true }); fake.queueObject({ ok: true });
    await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema });
    await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema });
    expect(sleeps).toEqual([]);
  });
});

describe('pacing inside an agent loop', () => {
  it('paces each step, not just the call', async () => {
    const { router, fake, runId, sleeps } = setup(1000);
    fake.queueAgent(async (req) => {
      await req.pace!.before(500); req.pace!.after({ inputTokens: 800, outputTokens: 0 });
      await req.pace!.before(500); req.pace!.after({ inputTokens: 100, outputTokens: 0 });
      return 'DONE';
    });
    const r = await router.for(runId).agent('builder', { label: 'build.t1', system: 's', prompt: 'p', tools: [], maxSteps: 3 });
    expect(r.text).toBe('DONE');
    expect(sleeps.some((ms) => ms >= 1000)).toBe(true);
  });
  it('REVIEW FOCUS 3: a failed step releases its reservation so the window is not poisoned', async () => {
    const { router, fake, runId, sleeps } = setup(1000);
    fake.queueAgent(async (req) => { await req.pace!.before(800); throw new LlmError('boom', 400); });
    await expect(router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 })).rejects.toThrow(/boom/);
    fake.queueAgent(async (req) => { await req.pace!.before(800); req.pace!.after({ inputTokens: 10, outputTokens: 0 }); return 'DONE'; });
    await router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 });
    expect(sleeps.filter((ms) => ms >= 1000)).toEqual([]);
  });
});

describe('learning limits from a 429', () => {
  it('persists the per-minute limit in the capability cache and waits the provider hint', async () => {
    const { router, fake, runId, sleeps, events, caps, config } = setup();
    fake.queueObject(new LlmError('Rate limit reached for model `m` on tokens per minute (TPM): Limit 8000, Used 7000, Requested 2000. Please try again in 7.5s.', 429, 7500));
    fake.queueObject({ ok: true });
    await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema });
    expect(caps.get(config.resolveRole('builder'))?.tpm).toBe(8000);
    expect(sleeps.some((ms) => ms >= 7500)).toBe(true);
    expect(events.some((e) => e.type === 'llm.rate_limited' && e.data.reason === 'provider')).toBe(true);
  });
  it('a learned limit applies to the next call without a restart', async () => {
    const { router, fake, runId, caps, config, sleeps } = setup();
    caps.patch(config.resolveRole('builder'), { tpm: 1000 });
    fake.usage = { inputTokens: 800, outputTokens: 0 };
    fake.queueObject({ ok: true }); fake.queueObject({ ok: true });
    await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema });
    await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema });
    expect(sleeps.some((ms) => ms >= 1000)).toBe(true);
  });
  it('config tokensPerMinute overrides a learned limit', async () => {
    const { router, fake, runId, caps, config, sleeps } = setup(1000);
    caps.patch(config.resolveRole('builder'), { tpm: 1_000_000 });
    fake.usage = { inputTokens: 800, outputTokens: 0 };
    fake.queueObject({ ok: true }); fake.queueObject({ ok: true });
    await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema });
    await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema });
    expect(sleeps.some((ms) => ms >= 1000)).toBe(true);
  });
});

describe('capability probe on first use', () => {
  const tool = (req: any) => req.tools[0];
  it('probes an unknown model once, then runs the real agent', async () => {
    const { router, fake, runId, caps, config, events } = setup(undefined, { autoProbe: true });
    fake.queueAgent(async (req) => { await tool(req).execute({ value: 'x' }); return 'done'; }); // probe: tool call
    fake.queueObject({ ok: true });                                                             // probe: json
    fake.queueAgent(async () => 'DONE');                                                        // the real agent call
    const r = await router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 });
    expect(r.text).toBe('DONE');
    expect(caps.get(config.resolveRole('builder'))).toMatchObject({ toolCalling: true, json: true });
    expect(events.some((e) => e.type === 'llm.probed')).toBe(true);
    fake.queueAgent(async () => 'DONE2');
    await router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 });
    expect(fake.calls.filter((c) => c.kind === 'object')).toHaveLength(1); // no second probe
  });
  it('a model that never calls the probe tool is routed to the text protocol', async () => {
    const { router, fake, runId } = setup(undefined, { autoProbe: true });
    fake.queueAgent(async () => 'no tools for me'); fake.queueObject({ ok: true });
    fake.queueComplete('{"action":"final","text":"DONE"}');
    const r = await router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 });
    expect(r.text).toBe('DONE');
  });
  it('REVIEW FOCUS 4: a rate-limited probe is not cached and does not stop the real call', async () => {
    const { router, fake, runId, caps, config } = setup(undefined, { autoProbe: true });
    fake.queueAgent(async () => { throw new LlmError('Rate limit reached', 429, 1000); }); // probe hits 429
    fake.queueAgent(async () => 'DONE');                                                    // real call proceeds natively
    const r = await router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 });
    expect(r.text).toBe('DONE');
    expect(caps.get(config.resolveRole('builder'))?.toolCalling).not.toBe(false);
  });
  it('is off by default so fake-backend tests keep their queues', async () => {
    const { router, fake, runId } = setup();
    fake.queueAgent(async () => 'DONE');
    await router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 });
    expect(fake.calls.filter((c) => c.kind === 'object')).toHaveLength(0);
  });
});

describe('a runtime tool error is not a capability verdict', () => {
  it('falls back for that call but does not persist toolCalling:false (only the probe decides)', async () => {
    const { router, fake, runId, caps, config } = setup();
    fake.queueAgent(async () => { throw new LlmError('bad request: tool use failed', 400); });
    fake.queueComplete('{"action":"final","text":"DONE"}');
    const r = await router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 });
    expect(r.text).toBe('DONE');
    expect(caps.get(config.resolveRole('builder'))?.toolCalling).not.toBe(false);
  });
});

describe('a verified tool-capable model', () => {
  const verified = (caps: CapabilityStore, config: ConfigService) => caps.patch(config.resolveRole('builder'), { toolCalling: true, json: true, probedAt: 1 });
  it('does not fall back to the text protocol on a tool-related 400 (the real error is surfaced)', async () => {
    const { router, fake, runId, caps, config } = setup();
    verified(caps, config);
    fake.queueAgent(async () => { throw new LlmError('Invalid request: tool schema rejected', 400); });
    await expect(router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 })).rejects.toThrow(/tool schema rejected/);
    expect(fake.calls.filter((c) => c.kind === 'complete')).toHaveLength(0);
  });
  it("retries Groq's 'Parsing failed ... failed_generation' 400 too", async () => {
    const { router, fake, runId, caps, config } = setup();
    verified(caps, config);
    fake.queueAgent(async () => { throw new LlmError("Parsing failed. The model generated output that could not be parsed. See 'failed_generation' for more details.", 400); });
    fake.queueAgent(async () => 'DONE');
    expect((await router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 })).text).toBe('DONE');
  });
  it('retries Groq tool_use_failed (a malformed tool call is transient)', async () => {
    const { router, fake, runId, caps, config, events } = setup();
    verified(caps, config);
    fake.queueAgent(async () => { throw new LlmError("Failed to call a function. code: 'tool_use_failed'", 400); });
    fake.queueAgent(async () => 'DONE');
    const r = await router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 });
    expect(r.text).toBe('DONE');
    expect(events.some((e) => e.type === 'llm.retry')).toBe(true);
    expect(fake.calls.filter((c) => c.kind === 'complete')).toHaveLength(0);
  });
});

describe('text-protocol fallback', () => {
  it('reports "model requires native tool calling" instead of the raw provider error', async () => {
    const { router, fake, runId, caps, config } = setup();
    caps.patch(config.resolveRole('builder'), { toolCalling: false, probedAt: 1 });
    fake.queueComplete(new LlmError('Tool choice is none, but model called a tool', 400));
    await expect(router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 2 })).rejects.toThrow(/model requires native tool calling/);
  });
});

describe('failover instead of waiting', () => {
  const withFallback = () => {
    const s = setup(1000);
    s.config.patch({ fallback: [{ provider: 'groq', model: 'qwen/fallback' }] });
    s.fake.usage = { inputTokens: 800, outputTokens: 0 };
    return s;
  };
  it('moves to the fallback model when the primary would have to wait, and says so', async () => {
    const { router, fake, runId, sleeps, events } = withFallback();
    fake.queueObject({ ok: true }); fake.queueObject({ ok: true });
    const llm = router.for(runId);
    await llm.object('builder', { label: 'x', system: 's', prompt: 'p', schema });
    await llm.object('builder', { label: 'x', system: 's', prompt: 'p', schema }); // primary window is full
    expect(fake.calls.map((c) => c.model)).toEqual(['openai/gpt-oss-120b', 'qwen/fallback']);
    expect(sleeps.filter((ms) => ms >= 1000)).toEqual([]);
    expect(events.find((e) => e.type === 'llm.failover')?.data).toMatchObject({ from: 'groq:openai/gpt-oss-120b', to: 'groq:qwen/fallback', reason: 'rate_limit' });
  });
  it('an agent step that would wait fails the whole call over to the fallback model', async () => {
    const { router, fake, runId } = withFallback();
    fake.queueAgent(async (req) => { await req.pace!.before(500); req.pace!.after({ inputTokens: 800, outputTokens: 0 }); return 'DONE'; });
    fake.queueAgent(async (req) => { await req.pace!.before(500); return 'unreachable on primary'; }); // would wait on the primary
    fake.queueAgent(async (req) => { await req.pace!.before(500); req.pace!.after({ inputTokens: 10, outputTokens: 0 }); return 'FROM FALLBACK'; });
    const llm = router.for(runId);
    await llm.agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 });
    const r = await llm.agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3 });
    expect(r.text).toBe('FROM FALLBACK');
    expect(fake.calls.map((c) => c.model)).toEqual(['openai/gpt-oss-120b', 'openai/gpt-oss-120b', 'qwen/fallback']);
  });
  it('the last candidate still waits (there is nowhere else to go)', async () => {
    const { router, fake, runId, sleeps } = setup(1000); // no fallback configured
    fake.usage = { inputTokens: 800, outputTokens: 0 };
    fake.queueObject({ ok: true }); fake.queueObject({ ok: true });
    await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema });
    await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema });
    expect(sleeps.some((ms) => ms >= 1000)).toBe(true);
  });
  it('a real 429 on the primary leaves the fallback model unblocked', async () => {
    const { router, fake, runId, sleeps } = withFallback();
    fake.queueObject(new LlmError('Rate limit reached for model `m` on tokens per minute (TPM): Limit 8000, Used 7900, Requested 500. Please try again in 40s.', 429, 40000));
    fake.queueObject({ ok: true });
    await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema });
    expect(fake.calls.map((c) => c.model)).toEqual(['openai/gpt-oss-120b', 'qwen/fallback']);
    expect(sleeps.filter((ms) => ms >= 1000)).toEqual([]);
  });
});

describe('claude-cli provider', () => {
  it('is never probed (the CLI brings its own tools) and receives the working directory', async () => {
    const { router, fake, runId, config } = setup(undefined, { autoProbe: true });
    config.patch({ providers: { claude: { baseUrl: 'claude-cli://local', kind: 'claude-cli' } }, models: { builder: { provider: 'claude', model: 'haiku' } } });
    let cwd: string | undefined;
    fake.queueAgent(async (req: any) => { cwd = req.cwd; return 'DONE'; });
    const r = await router.for(runId).agent('builder', { label: 'b', system: 's', prompt: 'p', tools: [], maxSteps: 3, cwd: 'C:/repo' });
    expect(r.text).toBe('DONE');
    expect(cwd).toBe('C:/repo');
    expect(fake.calls.filter((c) => c.kind === 'object')).toHaveLength(0);
  });
});
