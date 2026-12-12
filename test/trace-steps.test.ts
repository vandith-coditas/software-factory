import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../src/config/service';
import { Store } from '../src/store/store';
import { Meter } from '../src/events/bus';
import { RateLimiter } from '../src/llm/limiter';
import { FakeBackend } from '../src/llm/fake';
import { CapabilityStore } from '../src/llm/caps';
import { Router } from '../src/llm/router';
import { BlobStore } from '../src/observability/blobs';
import { Tracer } from '../src/observability/tracer';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'ts-'));
  const config = new ConfigService({ dir, env: { GROQ_API_KEY: 'k' } });
  const store = new Store(join(dir, 'f.db'));
  const runId = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
  const fake = new FakeBackend();
  const events: { type: string; data: any }[] = [];
  const blobs = new BlobStore({ dirOf: (id) => join(dir, id), captureContent: () => true, maxBytes: () => 1_000_000 });
  const tracer = new Tracer({ emitter: { emit: (_r, type, data) => { events.push({ type, data }); } }, blobs });
  const sleep = async () => {};
  const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, () => 0, sleep), caps: new CapabilityStore(), sleep, autoProbe: false, tracer, emit: (_r, type, data) => { events.push({ type, data }); } });
  return { router, fake, runId, events, blobs };
}

describe('agent steps', () => {
  it('emits an agent.thought per reported step, under the llm span', async () => {
    const { router, fake, runId, events, blobs } = setup();
    fake.queueAgent(async (req: any) => {
      req.onStep({ index: 0, text: 'I will read the file', toolCalls: [{ name: 'read_file', args: {} }] });
      req.onStep({ index: 1, text: 'Now write it', toolCalls: [{ name: 'write_file', args: {} }] });
      return 'DONE';
    });
    await router.for(runId).agent('builder', { label: 'build.t1', system: 's', prompt: 'p', tools: [], maxSteps: 5 });
    const llm = events.find((e) => e.type === 'span.start')!.data;
    const th = events.filter((e) => e.type === 'agent.thought').map((e) => e.data);
    expect(th).toHaveLength(2);
    expect(th[0].spanId).toBe(llm.spanId);
    expect(blobs.get(runId, th[0].textBlob)).toBe('I will read the file');
    expect(th[1].toolNames).toEqual(['write_file']);
  });
  it('a backend that never reports steps still yields one thought with the final text', async () => {
    const { router, fake, runId, events, blobs } = setup();
    fake.queueAgent(async () => 'DONE: all good');
    await router.for(runId).agent('builder', { label: 'build.t1', system: 's', prompt: 'p', tools: [], maxSteps: 5 });
    const th = events.filter((e) => e.type === 'agent.thought').map((e) => e.data);
    expect(th).toHaveLength(1);
    expect(blobs.get(runId, th[0].textBlob)).toBe('DONE: all good');
  });
});
