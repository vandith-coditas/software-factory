import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../src/config/service';
import { Store } from '../src/store/store';
import { EventBus } from '../src/events/bus';
import { Reporter, linksFor } from '../src/reporter/reporter';
import { teamHeartbeatMessage } from '../src/reporter/floor';

let config: ConfigService, store: Store, bus: EventBus, dir: string, projectId: string;
const sent: any[] = [];
const fetchFn = (async (_u: string, i: any) => { sent.push(JSON.parse(i.body)); return { ok: true, status: 202 }; }) as any;
const mk = () => new Reporter({ store, bus, config, fetchFn });

beforeEach(() => {
  sent.length = 0;
  dir = mkdtempSync(join(tmpdir(), 'rteam-'));
  config = new ConfigService({ dir, env: {} }); config.patch({ reporter: { url: 'http://floor/api', token: 'tok', intervalSec: 1 } });
  store = new Store(join(dir, 'f.db')); bus = new EventBus(store);
  projectId = store.ensureProject({ name: 'p', repo: 'https://github.com/o/r' }).project.id;
});
afterEach(() => vi.useRealTimers());

describe('team heartbeat', () => {
  it('stays silent until a project has a ticket', async () => {
    const r = mk(); expect(r.teamReady()).toBe(false); expect(await r.sendIdle()).toBe(false); expect(sent).toHaveLength(0);
  });
  it('once a project has a ticket and nothing is running: stages once, then a heartbeat that leaves status alone', async () => {
    store.createItem({ projectId, kind: 'ticket', title: 't', description: 'r' });
    const r = mk(); expect(r.teamReady()).toBe(true);
    await r.sendIdle(); await r.sendIdle();
    expect(sent.map((m) => m.type)).toEqual(['pipeline', 'heartbeat', 'heartbeat']);
    expect(sent[0].stages.length).toBeGreaterThan(1);
    expect(sent[1]).not.toHaveProperty('status'); // a working status would clear a finished tile's finish time
    expect(sent[1].stage).toBe('discover'); // the Floor only applies "now" when a stage comes with it
    expect(sent[1].now).toMatch(/waiting/i);
  });
  it('is sent on the timer only while no run is active, and never without a URL and token', async () => {
    vi.useFakeTimers();
    store.createItem({ projectId, kind: 'ticket', title: 't', description: 'r' });
    const r = mk(); r.start();
    await vi.advanceTimersByTimeAsync(1100);
    expect(sent.some((m) => m.type === 'heartbeat' && !m.run_id?.startsWith('run'))).toBe(true);
    sent.length = 0;
    const run = store.createRun({ repo: '', requirement: 'r', workdir: '', branch: 'b' }); store.updateRun(run.id, { status: 'running', stage: 'build' });
    await vi.advanceTimersByTimeAsync(1100);
    expect(sent.every((m) => m.run_id === run.id)).toBe(true); // the run reports; no idle heartbeat on top
    r.stop();
  });
  it('a failed send never throws', async () => {
    store.createItem({ projectId, kind: 'ticket', title: 't', description: 'r' });
    const r = new Reporter({ store, bus, config, fetchFn: (async () => { throw new Error('down'); }) as any });
    await expect(r.sendIdle()).resolves.toBe(false);
  });
});

describe('send log', () => {
  it('logs the message type and the answer from the Floor, never the token', async () => {
    store.createItem({ projectId, kind: 'ticket', title: 't', description: 'r' });
    const lines: string[] = [];
    const r = new Reporter({ store, bus, config, fetchFn, log: (l) => lines.push(l) });
    await r.sendIdle();
    expect(lines).toEqual(['[floor] pipeline -> 202', '[floor] heartbeat -> 202']);
    const bad = new Reporter({ store, bus, config, fetchFn: (async () => ({ ok: false, status: 401 })) as any, log: (l) => lines.push(l) });
    await bad.sendIdle();
    expect(lines.at(-1)).toBe('[floor] pipeline -> 401');
    expect(lines.join('\n')).not.toContain('tok');
  });
  it('sends the first heartbeat soon after start, not a whole interval later', async () => {
    vi.useFakeTimers(); config.patch({ reporter: { intervalSec: 60 } });
    store.createItem({ projectId, kind: 'ticket', title: 't', description: 'r' });
    const r = mk(); r.start();
    await vi.advanceTimersByTimeAsync(2000); // far less than the 60 second interval
    expect(sent.some((m) => m.type === 'heartbeat')).toBe(true);
    r.stop();
  });
});

describe('linksFor', () => {
  it('derives repo from the pull request, keeps pr, and adds deploy only when one is configured', () => {
    expect(linksFor({ pr: 'https://github.com/o/r/pull/12', runRepo: '', deploy: undefined })).toEqual({ repo: 'https://github.com/o/r', pr: 'https://github.com/o/r/pull/12' });
    expect(linksFor({ pr: undefined, runRepo: 'https://github.com/o/r.git', deploy: 'https://live.example.com' })).toEqual({ repo: 'https://github.com/o/r', deploy: 'https://live.example.com' });
    expect(linksFor({ pr: undefined, runRepo: 'C:\\work\\repo', deploy: undefined })).toEqual({}); // a local path is not a link
  });
});

describe('idle heartbeat shape', () => {
  it('carries a stage but no status, which the Floor needs before it applies "now"', () => {
    const m = teamHeartbeatMessage();
    expect(m).toMatchObject({ type: 'heartbeat', stage: 'discover' });
    expect(m).not.toHaveProperty('status');
    expect(m.now.length).toBeGreaterThan(0);
  });
});

describe('only new tickets', () => {
  it('a ticket from an earlier session does not start the idle heartbeat; one created after start does', async () => {
    store.createItem({ projectId, kind: 'ticket', title: 'old', description: 'r' });
    await new Promise((r) => setTimeout(r, 5));
    const r = new Reporter({ store, bus, config, fetchFn, onlyNewTickets: true });
    expect(r.teamReady()).toBe(false); expect(await r.sendIdle()).toBe(false); expect(sent).toHaveLength(0);
    await new Promise((res) => setTimeout(res, 5));
    store.createItem({ projectId, kind: 'ticket', title: 'new', description: 'r' });
    expect(r.teamReady()).toBe(true);
    await r.sendIdle();
    expect(sent.map((m) => m.type)).toEqual(['pipeline', 'heartbeat']);
  });
});
