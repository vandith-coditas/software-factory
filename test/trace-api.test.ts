import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { createApp } from '../src/server/app';

const TOKEN = 'tok-123';
const H = { 'x-factory-token': TOKEN, 'content-type': 'application/json', host: '127.0.0.1:4317' };
let f: ReturnType<typeof createFactory>, app: ReturnType<typeof createApp>;
const call = (path: string) => app.request(path, { method: 'GET', headers: H });

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'ta-'));
  f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'cfg'), backend: new FakeBackend(), sleep: async () => {}, env: {} });
  app = createApp(f, { token: TOKEN });
});

describe('trace API', () => {
  it('returns spans, handoffs and serves blobs; rejects path-like shas', async () => {
    const run = f.store.createRun({ repo: 'r', requirement: 'x', workdir: '', branch: 'b' });
    await f.tracer.span(run.id, 'task', 't1', {}, async (h) => {
      h.set({ promptBlob: h.blob('the prompt sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789') });
      f.tracer.handoff(run.id, { from: 'planner', to: 'builder', kind: 'prompt', summary: 's', taskId: 't1', content: 'hello' });
    });
    const t: any = await (await call(`/api/runs/${run.id}/trace`)).json();
    expect(t.spans[0]).toMatchObject({ kind: 'task', name: 't1', status: 'ok' });
    expect(t.handoffs[0]).toMatchObject({ from: 'planner', to: 'builder', kind: 'prompt' });
    const blob = await call(`/api/runs/${run.id}/trace/blob/${t.handoffs[0].blob}`);
    expect(blob.status).toBe(200);
    expect(await blob.text()).toBe('hello');
    const secret = await (await call(`/api/runs/${run.id}/trace/blob/${t.spans[0].attrs.promptBlob}`)).text();
    expect(secret).not.toContain('sk-ant-api03');
    expect((await call(`/api/runs/${run.id}/trace/blob/..%2F..%2Fx`)).status).toBe(404);
    const tr: any = await (await call(`/api/runs/${run.id}/tasks/t1/transcript`)).json();
    expect(tr.items.some((i: any) => i.kind === 'prompt')).toBe(true);
  });
  it('captureContent off: no blobs, spans still recorded', async () => {
    f.config.patch({ observability: { captureContent: false } });
    const run = f.store.createRun({ repo: 'r', requirement: 'x', workdir: '', branch: 'b' });
    await f.tracer.span(run.id, 'task', 't1', {}, async (h) => { h.set({ promptBlob: h.blob('secret plan') }); });
    const t: any = await (await call(`/api/runs/${run.id}/trace`)).json();
    expect(t.spans).toHaveLength(1);
    expect(t.spans[0].attrs.promptBlob).toBeUndefined();
  });
  it('404 for an unknown run', async () => { expect((await call('/api/runs/nope/trace')).status).toBe(404); });
});
