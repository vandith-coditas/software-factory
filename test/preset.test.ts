import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService, publicConfig } from '../src/config/service';
import { ROLES } from '../src/config/types';
import { applySharedQwen } from '../src/config/presets';
import { createFactory } from '../src/factory';
import { createApp } from '../src/server/app';
import { FakeBackend } from '../src/llm/fake';

it('points every role at the shared Qwen provider and masks the key', () => {
  const c = new ConfigService({ dir: mkdtempSync(join(tmpdir(), 'pq-')), env: {} });
  applySharedQwen(c, { baseUrl: 'https://llm.example.org/v1', apiKey: 'qk-secret-1', model: 'Qwen/Qwen3-Coder', contextTokens: 64000 });
  for (const r of ROLES) expect(c.resolveRole(r)).toMatchObject({ provider: 'shared-qwen', model: 'Qwen/Qwen3-Coder', baseUrl: 'https://llm.example.org/v1', apiKey: 'qk-secret-1', contextTokens: 64000, kind: 'openai' });
  expect(JSON.stringify(publicConfig(c.get()))).not.toContain('qk-secret-1');
});
it('re-applying with no key keeps the stored key', () => {
  const c = new ConfigService({ dir: mkdtempSync(join(tmpdir(), 'pq-')), env: {} });
  applySharedQwen(c, { baseUrl: 'https://a.example.org/v1', apiKey: 'qk-1', model: 'm1' });
  applySharedQwen(c, { baseUrl: 'https://b.example.org/v1', model: 'm2' });
  expect(c.resolveRole('builder')).toMatchObject({ baseUrl: 'https://b.example.org/v1', apiKey: 'qk-1', model: 'm2' });
});

describe('POST /api/presets/shared-qwen', () => {
  const TOKEN = 'tok-123';
  let app: ReturnType<typeof createApp>, f: ReturnType<typeof createFactory>;
  const H = { 'x-factory-token': TOKEN, 'content-type': 'application/json', host: '127.0.0.1:4317' };
  const call = (method: string, path: string, body?: unknown) => app.request(path, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
  beforeEach(() => {
    const root = mkdtempSync(join(tmpdir(), 'pqa-'));
    f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'cfg'), backend: new FakeBackend(), sleep: async () => {}, env: {} });
    app = createApp(f, { token: TOKEN });
  });
  it('applies the preset and never echoes the key', async () => {
    const res = await call('POST', '/api/presets/shared-qwen', { baseUrl: 'https://llm.example.org/v1', apiKey: 'qk-secret-2', model: 'qwen3-coder' });
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain('qk-secret-2');
    const raw = await (await call('GET', '/api/config')).text();
    expect(raw).not.toContain('qk-secret-2');
    expect(JSON.parse(raw).config.providers['shared-qwen'].apiKey).toBe('***');
  });
  it('in reveal mode refuses a Claude model id', async () => {
    f.config.patch({ revealMode: true });
    const res = await call('POST', '/api/presets/shared-qwen', { baseUrl: 'https://llm.example.org/v1', model: 'claude-3-haiku' });
    expect(res.status).toBe(400);
  });
});
