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

const seed = () => {
  const run = f.store.createRun({ repo: 'r', requirement: 'add multiply', workdir: '', branch: 'b' });
  f.store.updateRun(run.id, { status: 'running', stage: 'build' });
  f.artifacts.write(run.id, 'plan.json', { tasks: [{ id: 't1', title: 'Add multiply', description: 'd', files: [], dependsOn: [], test: 't', acceptance: 'a', status: 'running' }] });
  f.bus.emit(run.id, 'task.phase', { taskId: 't1', phase: 'building', attempt: 1, agent: 'builder' });
  f.store.addMeter({ runId: run.id, role: 'builder', provider: 'groq', model: 'm', label: 'build.t1', inputTokens: 100, outputTokens: 10, ms: 1 });
  return run.id;
};

describe('board API', () => {
  it('GET /api/runs/:id/board returns the run board', async () => {
    const id = seed();
    const res = await call('GET', `/api/runs/${id}/board`);
    expect(res.status).toBe(200);
    const b: any = await res.json();
    expect(b.run).toMatchObject({ id, station: 'build' });
    expect(b.tasks[0]).toMatchObject({ id: 't1', column: 'build', agent: 'builder', tokens: { input: 100, output: 10, calls: 1 } });
  });
  it('404s for an unknown run', async () => {
    expect((await call('GET', '/api/runs/nope/board')).status).toBe(404);
    expect((await call('GET', '/api/runs/nope/status')).status).toBe(404);
  });
  it('GET /api/board lists runs with stats', async () => {
    seed();
    const w: any = await (await call('GET', '/api/board')).json();
    expect(w.runs).toHaveLength(1); expect(w.stats.active).toBe(1);
  });
  it('GET /api/runs/:id/status is the slide-20 text', async () => {
    const id = seed();
    const res = await call('GET', `/api/runs/${id}/status`);
    expect(res.headers.get('content-type')).toMatch(/text\/plain/);
    const t = await res.text();
    expect(t).toMatch(/^# status · team software-factory · \d\d:\d\d\ntask:/);
    expect(t).toContain('station:  build');
  });
  it('GET /api/runs/:id/tasks/:taskId returns the card, the task and its events', async () => {
    const id = seed();
    const d: any = await (await call('GET', `/api/runs/${id}/tasks/t1`)).json();
    expect(d.card.id).toBe('t1'); expect(d.task.title).toBe('Add multiply'); expect(d.events.some((e: any) => e.type === 'task.phase')).toBe(true);
    expect((await call('GET', `/api/runs/${id}/tasks/zzz`)).status).toBe(404);
  });
  it('requires the token', async () => {
    expect((await call('GET', '/api/board', undefined, { host: '127.0.0.1' })).status).toBe(401);
    expect((await call('GET', '/api/stream', undefined, { host: '127.0.0.1' })).status).toBe(401);
  });
  it('never leaks a configured key through board, status or task detail', async () => {
    const id = seed();
    f.config.resolveRole('builder');
    f.bus.emit(id, 'agent.step', { taskId: 't1', agent: 'builder', summary: 'ran echo gsk_supersecretkey_1234567890' });
    for (const p of [`/api/runs/${id}/board`, '/api/board', `/api/runs/${id}/status`, `/api/runs/${id}/tasks/t1`]) {
      expect(await (await call('GET', p)).text()).not.toContain('gsk_supersecretkey_1234567890');
    }
  });
});
