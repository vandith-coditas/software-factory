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
import { BlobStore } from '../src/observability/blobs';
import { Tracer } from '../src/observability/tracer';

const schema = z.object({ ok: z.boolean() });
function setup(capture = true) {
  const dir = mkdtempSync(join(tmpdir(), 'tl-'));
  const config = new ConfigService({ dir, env: { GROQ_API_KEY: 'k' } });
  const store = new Store(join(dir, 'f.db'));
  const runId = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
  const fake = new FakeBackend();
  const events: { type: string; data: any }[] = [];
  const blobs = new BlobStore({ dirOf: (id) => join(dir, id), captureContent: () => capture, maxBytes: () => 1_000_000 });
  const tracer = new Tracer({ emitter: { emit: (_r, type, data) => { events.push({ type, data }); } }, blobs });
  const sleep = async () => {};
  const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, () => 0, sleep), caps: new CapabilityStore(), sleep, autoProbe: false, tracer });
  return { router, fake, runId, events, blobs };
}

describe('llm spans', () => {
  it('records role, tokens and the prompt/response as blobs', async () => {
    const { router, fake, runId, events, blobs } = setup();
    fake.queueObject({ ok: true });
    await router.for(runId).object('planner', { label: 'plan', system: 'SYS', prompt: 'PROMPT', schema });
    const start = events.find((e) => e.type === 'span.start')!.data;
    const end = events.find((e) => e.type === 'span.end')!.data;
    expect(start).toMatchObject({ kind: 'llm', name: 'plan' });
    expect(start.attrs.role).toBe('planner');
    expect(blobs.get(runId, end.attrs.promptBlob)).toBe('PROMPT');
    expect(blobs.get(runId, end.attrs.systemBlob)).toBe('SYS');
    expect(blobs.get(runId, end.attrs.responseBlob)).toContain('"ok":true');
  });
  it('records no content blobs when capture is off', async () => {
    const { router, fake, runId, events } = setup(false);
    fake.queueObject({ ok: true });
    await router.for(runId).object('planner', { label: 'plan', system: 'S', prompt: 'P', schema });
    const end = events.find((e) => e.type === 'span.end')!.data;
    expect(end.attrs.promptBlob).toBeUndefined();
    expect(end.attrs.responseBlob).toBeUndefined();
    expect(end.status).toBe('ok');
  });
});
