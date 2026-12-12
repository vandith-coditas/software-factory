import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Store } from '../src/store/store';
import { ArtifactStore } from '../src/store/artifacts';

let dir: string; let store: Store;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'st-')); store = new Store(join(dir, 'factory.db')); });

describe('Store', () => {
  it('creates and lists runs, updates status', () => {
    const r = store.createRun({ repo: '/r', requirement: 'req', workdir: '/w', branch: 'b' });
    expect(store.getRun(r.id)?.status).toBe('queued');
    store.updateRun(r.id, { status: 'running', stage: 'build' });
    expect(store.listRuns()[0]).toMatchObject({ status: 'running', stage: 'build' });
  });
  it('events are ordered and filterable by id', () => {
    const r = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
    const a = store.addEvent(r.id, 'a', { x: 1 });
    store.addEvent(r.id, 'b', {});
    expect(store.listEvents(r.id, a).map((e) => e.type)).toEqual(['b']);
  });
  it('sums meter totals', () => {
    const r = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
    store.addMeter({ runId: r.id, role: 'builder', provider: 'g', model: 'm', label: 'l', inputTokens: 10, outputTokens: 5, ms: 100 });
    store.addMeter({ runId: r.id, role: 'builder', provider: 'g', model: 'm', label: 'l', inputTokens: 1, outputTokens: 2, ms: 50 });
    expect(store.meterTotals(r.id)).toEqual({ inputTokens: 11, outputTokens: 7, calls: 2, ms: 150 });
  });
  it('escalation lifecycle and human inputs', () => {
    const r = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
    const id = store.addEscalation(r.id, { taskId: 't1', kind: 'access', reason: 'no token' });
    expect(store.escalationAnswer(r.id, 't1')).toBeUndefined();
    store.answerEscalation(id, 'use token X');
    expect(store.escalationAnswer(r.id, 't1')).toBe('use token X');
    store.addHumanInput(r.id, 'model_switch', 'builder->x');
    expect(store.countHumanInputs(r.id)).toBe(1);
  });
  it('marks running runs interrupted on recovery', () => {
    const r = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
    store.updateRun(r.id, { status: 'running' });
    store.markInterrupted();
    expect(store.getRun(r.id)?.status).toBe('interrupted');
  });
});

describe('ArtifactStore', () => {
  const S = z.object({ a: z.number() });
  it('writes atomically (no tmp left) and reads validated', () => {
    const a = new ArtifactStore(dir);
    a.write('r1', 'x.json', { a: 1 });
    expect(readdirSync(a.dir('r1')).filter((f) => f.includes('.tmp-'))).toEqual([]);
    expect(a.read('r1', 'x.json', S)).toEqual({ a: 1 });
  });
  it('rejects corrupt or invalid artifact content', () => {
    const a = new ArtifactStore(dir);
    a.write('r1', 'y.json', { a: 1 });
    writeFileSync(join(a.dir('r1'), 'y.json'), '{"a":"nope"}');
    expect(() => a.read('r1', 'y.json', S)).toThrow();
    expect(a.readOptional('r1', 'missing.json', S)).toBeUndefined();
  });
});
