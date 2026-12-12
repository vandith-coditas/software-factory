import { describe, it, expect, beforeEach } from 'vitest';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { LlmError } from '../src/llm/types';
import { createApp } from '../src/server/app';
import { git } from '../src/tools/git';

const TOKEN = 'tok-123';
let fake: FakeBackend, f: ReturnType<typeof createFactory>, app: ReturnType<typeof createApp>, root: string;
const H = { 'x-factory-token': TOKEN, 'content-type': 'application/json', host: '127.0.0.1:4317' };
const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = H) =>
  app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'srv-'));
  fake = new FakeBackend();
  f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'cfg'), backend: fake, sleep: async () => {}, env: { GROQ_API_KEY: 'gsk_supersecretkey_1234567890' } });
  app = createApp(f, { token: TOKEN });
});

describe('auth', () => {
  it('REVIEW FOCUS 1: rejects missing and wrong tokens on REST and on the stream', async () => {
    expect((await call('GET', '/api/runs', undefined, { host: '127.0.0.1' })).status).toBe(401);
    expect((await call('GET', '/api/runs', undefined, { 'x-factory-token': 'nope', host: '127.0.0.1' })).status).toBe(401);
    expect((await call('GET', '/api/runs/x/stream', undefined, { host: '127.0.0.1' })).status).toBe(401);
    expect((await call('GET', '/api/runs/x/stream?token=bad', undefined, { host: '127.0.0.1' })).status).toBe(401);
  });
  it('accepts the token as a header; rejects foreign Host headers', async () => {
    expect((await call('GET', '/api/runs')).status).toBe(200);
    expect((await call('GET', '/api/runs', undefined, { ...H, host: 'evil.example.com' })).status).toBe(403);
  });
});

describe('config and keys', () => {
  it('REVIEW FOCUS 3: never returns keys, reports whether they are present', async () => {
    await call('PUT', '/api/providers/acme', { baseUrl: 'https://acme.test/v1', apiKey: 'sk-inline-secret-abcdefghijklmnop' });
    const res = await call('GET', '/api/config');
    const text = await res.text();
    expect(text).not.toContain('sk-inline-secret');
    expect(text).not.toContain('gsk_supersecret');
    const body = JSON.parse(text);
    expect(body.keys).toMatchObject({ acme: true, groq: true, openrouter: false });
    expect(body.roles).toContain('builder');
  });
  it('PUT provider validates the URL and keeps an existing key when none is sent', async () => {
    expect((await call('PUT', '/api/providers/bad', { baseUrl: 'not a url' })).status).toBe(400);
    await call('PUT', '/api/providers/acme', { baseUrl: 'https://acme.test/v1', apiKey: 'sk-inline-secret-abcdefghijklmnop' });
    await call('PUT', '/api/providers/acme', { baseUrl: 'https://acme.test/v2' });
    expect(f.config.resolveModel('acme', 'm', 'default').apiKey).toBe('sk-inline-secret-abcdefghijklmnop');
  });
  it('PATCH config accepts the publish section', async () => {
    expect((await call('PATCH', '/api/config', { publish: { enabled: true, trunk: 'main' } })).status).toBe(200);
    expect(f.config.get().publish).toMatchObject({ enabled: true, trunk: 'main', remote: 'origin', tagPrefix: 'v' });
    expect((await (await call('GET', '/api/config')).json()).config.publish.enabled).toBe(true);
  });
  it('the reporter token round-trips masked and a masked echo never overwrites it', async () => {
    await call('PATCH', '/api/config', { reporter: { url: 'http://floor/x', token: 'real-token' } });
    const got = await (await call('GET', '/api/config')).json();
    expect(got.config.reporter.token).toBe('***');
    expect(JSON.stringify(got)).not.toContain('real-token');
    await call('PATCH', '/api/config', { reporter: { url: 'http://floor/y', token: '***' } });
    expect(f.config.get().reporter).toMatchObject({ url: 'http://floor/y', token: 'real-token' });
    expect(got.reporterUnauthorized).toBe(false);
  });
  it('PATCH config only accepts the allowed sections and records a human input for running runs', async () => {
    const run = f.store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
    f.store.updateRun(run.id, { status: 'running' });
    expect((await call('PATCH', '/api/config', { providers: {} })).status).toBe(400);
    expect((await call('PATCH', '/api/config', { limits: { maxBuildRetries: 5 } })).status).toBe(200);
    expect(f.config.get().limits.maxBuildRetries).toBe(5);
    expect(f.store.countHumanInputs(run.id)).toBe(1);
  });
});

describe('model switching', () => {
  it('REVIEW FOCUS 2: a failing model is rejected and the old mapping stays', async () => {
    fake.queueComplete('ok');
    const before = f.config.get().models.builder.model;
    // the backend errors on the check call
    fake.complete = async () => { throw new LlmError('model not found', 404); };
    const res = await call('PUT', '/api/models/builder', { provider: 'groq', model: 'does/not-exist' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/model check failed/i);
    expect(f.config.get().models.builder.model).toBe(before);
  });
  it('applies a working model, stores capabilities, and records the human input', async () => {
    const run = f.store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
    f.store.updateRun(run.id, { status: 'running' });
    fake.queueComplete('ok');
    fake.queueAgent(async () => 'no tools'); fake.queueObject({ ok: true });
    const res = await call('PUT', '/api/models/builder', { provider: 'groq', model: 'openai/gpt-oss-20b' });
    expect(res.status).toBe(200);
    expect(f.config.get().models.builder.model).toBe('openai/gpt-oss-20b');
    expect(f.caps.get({ provider: 'groq', model: 'openai/gpt-oss-20b' })).toBeTruthy();
    expect(f.store.listHumanInputs(run.id)[0].kind).toBe('model_switch');
  });
  it('rejects unknown roles and unknown providers', async () => {
    expect((await call('PUT', '/api/models/wizard', { provider: 'groq', model: 'x' })).status).toBe(400);
    expect((await call('PUT', '/api/models/builder', { provider: 'ghost', model: 'x' })).status).toBe(400);
  });
});

describe('runs', () => {
  it('REVIEW FOCUS 4: nonexistent repo gives 400 and no run row', async () => {
    const res = await call('POST', '/api/runs', { repo: join(root, 'missing'), requirement: 'x' });
    expect(res.status).toBe(400);
    expect(f.store.listRuns()).toHaveLength(0);
  });
  it('validates the body', async () => {
    expect((await call('POST', '/api/runs', { repo: '' })).status).toBe(400);
  });
  it('creates a run, returns 202 and exposes the detail and event endpoints', async () => {
    const src = join(root, 'src-repo');
    cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
    await git(src, ['init', '-q']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);
    const res = await call('POST', '/api/runs', { repo: src, requirement: 'add multiply' });
    expect(res.status).toBe(202);
    const { id } = await res.json();
    const detail = await (await call('GET', `/api/runs/${id}`)).json();
    expect(detail.run.id).toBe(id);
    expect(detail).toHaveProperty('assumptions');
    const events = await (await call('GET', `/api/runs/${id}/events?after=0`)).json();
    expect(events.some((e: any) => e.type === 'run.created')).toBe(true);
    expect((await call('GET', '/api/runs/unknown')).status).toBe(404);
  });
  it('resume conflicts while a run is running', async () => {
    const run = f.store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
    f.store.updateRun(run.id, { status: 'running' });
    expect((await call('POST', `/api/runs/${run.id}/resume`)).status).toBe(409);
  });
});

describe('escalations', () => {
  it('answering records the answer and a human input', async () => {
    const run = f.store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
    const id = f.store.addEscalation(run.id, { taskId: 't1', kind: 'access', reason: 'no token' });
    expect((await call('POST', `/api/escalations/${id}/answer`, { runId: run.id, answer: 'use token X' })).status).toBe(200);
    expect(f.store.escalationAnswer(run.id, 't1')).toBe('use token X');
    expect(f.store.countHumanInputs(run.id)).toBe(1);
  });
});

describe('claude-cli provider in the UI', () => {
  it('is recognised from its claude-cli:// address even when no kind was stored, needs no key, and is not probed on switch', async () => {
    await call('PUT', '/api/providers/claude', { baseUrl: 'claude-cli://local' }); // kind omitted, as saved by an older server
    const cfg = await (await call('GET', '/api/config')).json() as any;
    expect(cfg.keys.claude).toBe(true);
    fake.queueComplete('ok'); // the live check; no agent/object queued, so a probe would fail
    const res = await call('PUT', '/api/models/builder', { provider: 'claude', model: 'haiku' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).capabilities).toMatchObject({ toolCalling: true, json: true });
  });
});
