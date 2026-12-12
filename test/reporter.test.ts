import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../src/config/service';
import { Store } from '../src/store/store';
import { EventBus } from '../src/events/bus';
import { Reporter } from '../src/reporter/reporter';
import { ArtifactStore } from '../src/store/artifacts';

let config: ConfigService, store: Store, bus: EventBus, runId: string, artifacts: ArtifactStore;
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  config = new ConfigService({ dir, env: {} }); artifacts = new ArtifactStore(dir);
  store = new Store(join(dir, 'f.db')); bus = new EventBus(store);
  runId = store.createRun({ repo: '', requirement: 'r', workdir: '', branch: 'b' }).id;
  store.updateRun(runId, { status: 'running', stage: 'build' });
});

describe('Reporter board payload', () => {
  it('adds station, current task title, stuck-on and a real cost to the payload', () => {
    artifacts.write(runId, 'plan.json', { tasks: [{ id: 't2', title: 'Second task', description: '', files: [], dependsOn: [], test: 't', acceptance: 'a', status: 'running' }] });
    bus.emit(runId, 'task.started', { taskId: 't2', title: 'Second task' });
    bus.emit(runId, 'station.changed', { station: 'build' });
    store.addMeter({ runId, role: 'builder', provider: 'p', model: 'm', label: 'build.t2', inputTokens: 1_000_000, outputTokens: 0, ms: 1 });
    config.patch({ pricing: { 'p:m': { inputPerM: 3, outputPerM: 0 } } });
    const p: any = new Reporter({ store, bus, config, artifacts }).payloadFor(runId);
    expect(p).toMatchObject({ station: 'build', currentTaskTitle: 'Second task' });
    expect(p.costUsd).toBeCloseTo(3);
  });
  it('writes status.txt on a trigger event even when no reporter URL is configured', () => {
    artifacts.write(runId, 'plan.json', { tasks: [] });
    const r = new Reporter({ store, bus, config, artifacts }); r.start();
    bus.emit(runId, 'task.done', { taskId: 't1', commit: 'abc', tests: { passed: 1, failed: 0 } });
    r.stop();
    expect(artifacts.readText(runId, 'status.txt')).toMatch(/^# status · team /);
  });
});

describe('Reporter on a long run', () => {
  it('counts tasks and judges stalls from all events, not just the first 5000', () => {
    for (let i = 0; i < 5200; i++) bus.emit(runId, 'span.start', { i });
    bus.emit(runId, 'task.done', { taskId: 't1', commit: 'abc', tests: { passed: 0, failed: 0 } });
    const r = new Reporter({ store, bus, config, artifacts });
    expect(r.payloadFor(runId).tasksDone).toBe(1);
    expect(r.snapshotFor(runId).stalled).toBe(false);
  });
});

describe('Reporter', () => {
  it('builds a payload with stage, tasks, tokens, human inputs and assumptions', () => {
    bus.emit(runId, 'task.done', { taskId: 't1', commit: 'abc', tests: { passed: 3, failed: 0 } });
    bus.emit(runId, 'task.started', { taskId: 't2', title: 'Second' });
    store.addMeter({ runId, role: 'builder', provider: 'p', model: 'm', label: 'l', inputTokens: 5, outputTokens: 2, ms: 1 });
    store.addHumanInput(runId, 'change_request', 'x');
    const p: any = new Reporter({ store, bus, config }).payloadFor(runId);
    expect(p).toMatchObject({ runId, stage: 'build', status: 'running', tasksDone: 1, commits: ['abc'], tokens: { input: 5, output: 2 }, humanInputs: 1 });
    expect(p.tests).toEqual({ passed: 3, failed: 0 });
    expect(p.currentTask).toBe('t2');
  });
  it('POSTs to the configured URL', async () => {
    config.patch({ reporter: { url: 'http://central/x', token: 't' } });
    const calls: any[] = [];
    const r = new Reporter({ store, bus, config, fetchFn: (async (u: string, i: any) => { calls.push([u, JSON.parse(i.body)]); return { ok: true, status: 200 }; }) as any });
    expect(await r.send(runId)).toBe(true);
    expect(calls[0][0]).toBe('http://central/x');
    expect(calls[0][1].run_id).toBe(runId);
  });
  it('never throws when the endpoint is down, and keeps only the latest heartbeat for the next send', async () => {
    config.patch({ reporter: { url: 'http://central/x', token: 't' } });
    let fail = true; const bodies: any[] = [];
    const r = new Reporter({ store, bus, config, fetchFn: (async (_u: string, i: any) => { if (fail) throw new Error('down'); bodies.push(JSON.parse(i.body)); return { ok: true, status: 200 }; }) as any });
    expect(await r.send(runId)).toBe(false);
    fail = false;
    expect(await r.send(runId)).toBe(true);
    expect(bodies.map((b) => b.type)).toEqual(['pipeline', 'heartbeat']); // the older heartbeat was replaced, not duplicated
  });
  it('does nothing when no URL is configured', async () => {
    expect(await new Reporter({ store, bus, config }).send(runId)).toBe(false);
  });
});
