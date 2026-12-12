import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { createApp } from '../src/server/app';
import { git } from '../src/tools/git';

const TOKEN = 'tok-123';
let f: ReturnType<typeof createFactory>, app: ReturnType<typeof createApp>, repo: string;
const H = { 'x-factory-token': TOKEN, 'content-type': 'application/json', host: '127.0.0.1:4317' };
const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = H) =>
  app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (r: Response) => r.json() as Promise<any>;

beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), 'tapi-'));
  repo = join(root, 'repo'); await git(root, ['init', '-q', repo]);
  f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'cfg'), backend: new FakeBackend(), sleep: async () => {}, env: {} });
  app = createApp(f, { token: TOKEN });
});

const addProject = async (paused = true) => {
  const p = await json(await call('POST', '/api/projects', { repo }));
  if (paused) await call('PATCH', `/api/projects/${p.id}`, { paused: true }); // keep tickets queued: starting runs is the scheduler's test
  return p.id as string;
};
/** A project with a ticket whose run is in the given state, without running a pipeline. */
const withRunningTicket = async (runStatus: string) => {
  const id = await addProject();
  const t = f.store.createItem({ projectId: id, kind: 'ticket', title: 'running one', description: '' });
  const run = f.store.createRun({ repo, requirement: 'x', workdir: 'w', branch: 'b', projectId: id, itemId: t.id });
  f.store.updateItem(t.id, { status: 'active', runId: run.id }); f.store.updateRun(run.id, { status: runStatus });
  return { id, t, run };
};

describe('projects', () => {
  it('requires the token', async () => {
    expect((await call('GET', '/api/projects', undefined, { host: '127.0.0.1' })).status).toBe(401);
    expect((await call('POST', '/api/projects/x/tickets', { title: 'abc' }, { host: '127.0.0.1' })).status).toBe(401);
  });
  it('REVIEW FOCUS 4: adds a repo once, whatever the spelling', async () => {
    const a = await call('POST', '/api/projects', { repo }); expect(a.status).toBe(201);
    const b = await call('POST', '/api/projects', { repo: repo + (process.platform === 'win32' ? '\\' : '/') }); expect(b.status).toBe(200);
    expect((await json(b)).id).toBe((await json(a)).id);
    expect(await json(await call('GET', '/api/projects'))).toHaveLength(1);
  });
  it('rejects a repo path that does not exist and names the project from the path', async () => {
    expect((await call('POST', '/api/projects', { repo: join(repo, 'nope') })).status).toBe(400);
    expect((await json(await call('POST', '/api/projects', { repo }))).name).toBe('repo');
  });
  it('pauses and resumes; unknown project is 404', async () => {
    const id = await addProject(false);
    expect((await json(await call('PATCH', `/api/projects/${id}`, { paused: true }))).paused).toBe(true);
    expect((await call('PATCH', '/api/projects/nope', { paused: true })).status).toBe(404);
  });
});

describe('tickets', () => {
  it('creates tickets in order and reports counts', async () => {
    const id = await addProject();
    expect((await call('POST', `/api/projects/${id}/tickets`, { title: 'first thing' })).status).toBe(201);
    await call('POST', `/api/projects/${id}/tickets`, { title: 'second thing', description: 'details' });
    const d = await json(await call('GET', `/api/projects/${id}`));
    expect(d.tickets.map((t: any) => [t.title, t.status])).toEqual([['first thing', 'todo'], ['second thing', 'todo']]);
    expect(d.project.counts).toMatchObject({ todo: 2, in_progress: 0 });
  });
  it('rejects empty, whitespace-only and too-short titles', async () => {
    const id = await addProject();
    for (const title of ['', '   ', 'ab']) expect((await call('POST', `/api/projects/${id}/tickets`, { title })).status).toBe(400);
  });
  it('404 for an unknown project', async () => {
    expect((await call('POST', '/api/projects/nope/tickets', { title: 'abc def' })).status).toBe(404);
  });
});

describe('amendments', () => {
  it('409 when nothing is running or blocked', async () => {
    const id = await addProject();
    const r = await call('POST', `/api/projects/${id}/tickets`, { title: 'tweak it', amend: true });
    expect(r.status).toBe(409);
    expect((await json(r)).error).toMatch(/separate ticket/i);
    const done = await withRunningTicket('completed');
    expect((await call('POST', `/api/projects/${done.id}/tickets`, { title: 'tweak it', amend: true })).status).toBe(409);
  });
  it('queues an amendment on the running ticket through the existing change mechanism', async () => {
    const { id, t, run } = await withRunningTicket('running');
    const spy = vi.fn().mockResolvedValue(undefined); (f.runner as any).requestChange = spy;
    const r = await call('POST', `/api/projects/${id}/tickets`, { title: 'also validate length', description: 'max 500', amend: true });
    expect(r.status).toBe(202);
    const amendId = (await json(r)).id;
    expect(spy).toHaveBeenCalledWith(run.id, 'also validate length\n\nmax 500', amendId);
    const d = await json(await call('GET', `/api/projects/${id}`));
    expect(d.tickets.find((x: any) => x.id === t.id).amendments).toBe(1);
    expect(d.tickets.find((x: any) => x.id === amendId)).toMatchObject({ kind: 'amendment', parentId: t.id, status: 'in_progress' });
    expect(d.project.counts.todo).toBe(0);
  });
  it('an amendment on a blocked ticket is allowed (the run resumes)', async () => {
    const { id } = await withRunningTicket('failed');
    (f.runner as any).requestChange = vi.fn().mockResolvedValue(undefined);
    expect((await call('POST', `/api/projects/${id}/tickets`, { title: 'fix it properly', amend: true })).status).toBe(202);
  });
  it('marks the amendment failed if the change cannot even be queued', async () => {
    const { id } = await withRunningTicket('running');
    (f.runner as any).requestChange = vi.fn().mockRejectedValue(new Error('boom'));
    const amendId = (await json(await call('POST', `/api/projects/${id}/tickets`, { title: 'will fail ok', amend: true }))).id;
    await new Promise((r) => setTimeout(r, 10));
    expect(f.store.getItem(amendId)).toMatchObject({ status: 'failed', note: 'boom' });
  });
});

describe('retry and skip', () => {
  it('skip cancels a blocked ticket and 409s otherwise', async () => {
    const { t } = await withRunningTicket('failed');
    expect((await call('POST', `/api/tickets/${t.id}/skip`)).status).toBe(202);
    expect(f.store.getItem(t.id)!.status).toBe('cancelled');
    expect((await call('POST', `/api/tickets/${t.id}/skip`)).status).toBe(409);
    expect((await call('POST', '/api/tickets/nope/skip')).status).toBe(404);
  });
  it('retry resumes a blocked ticket\'s run', async () => {
    const { t, run } = await withRunningTicket('failed');
    const exec = vi.fn().mockResolvedValue(undefined); (f.runner as any).execute = exec;
    expect((await call('POST', `/api/tickets/${t.id}/retry`)).status).toBe(202);
    expect(exec).toHaveBeenCalledWith(run.id);
  });
  it('retry puts a ticket that never started back in the queue', async () => {
    const id = await addProject();
    const t = f.store.createItem({ projectId: id, kind: 'ticket', title: 'never started', description: '' });
    f.store.updateItem(t.id, { status: 'failed', note: 'clone failed' });
    expect((await call('POST', `/api/tickets/${t.id}/retry`)).status).toBe(202);
    expect(f.store.getItem(t.id)).toMatchObject({ status: 'todo' });
    expect(f.store.getItem(t.id)!.note).toBeUndefined();
  });
  it('retry is 409 for a ticket that is not blocked', async () => {
    const { t } = await withRunningTicket('running');
    expect((await call('POST', `/api/tickets/${t.id}/retry`)).status).toBe(409);
  });
});
it('serves the project board', async () => {
  const id = await addProject();
  await call('POST', `/api/projects/${id}/tickets`, { title: 'queued thing' });
  const b = await json(await call('GET', `/api/projects/${id}/board`));
  expect(b.queue.map((t: any) => t.title)).toEqual(['queued thing']);
  expect((await call('GET', '/api/projects/nope/board')).status).toBe(404);
});
