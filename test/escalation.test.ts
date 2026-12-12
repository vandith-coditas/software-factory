import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../src/config/service';
import { Store } from '../src/store/store';
import { EventBus } from '../src/events/bus';
import { Escalations } from '../src/runner/escalation';

describe('Escalations', () => {
  it('raises up to the cap, then refuses (task is parked instead)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'esc-'));
    const config = new ConfigService({ dir, env: {} }); config.patch({ limits: { maxEscalationsPerRun: 2 } });
    const store = new Store(join(dir, 'f.db')); const run = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
    const esc = new Escalations(store, new EventBus(store), config);
    expect(esc.raise(run.id, { taskId: 't1', kind: 'failure', reason: 'x' }).raised).toBe(true);
    expect(esc.raise(run.id, { taskId: 't2', kind: 'failure', reason: 'x' }).raised).toBe(true);
    expect(esc.raise(run.id, { taskId: 't3', kind: 'failure', reason: 'x' }).raised).toBe(false);
    expect(store.listEvents(run.id).filter((e) => e.type === 'escalation.suppressed')).toHaveLength(1);
  });
  it('answering records a human input and makes the answer available', () => {
    const dir = mkdtempSync(join(tmpdir(), 'esc-'));
    const config = new ConfigService({ dir, env: {} });
    const store = new Store(join(dir, 'f.db')); const run = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
    const esc = new Escalations(store, new EventBus(store), config);
    const { id } = esc.raise(run.id, { taskId: 't1', kind: 'access', reason: 'no token' });
    esc.answer(id!, run.id, 'token is in env');
    expect(store.escalationAnswer(run.id, 't1')).toBe('token is in env');
    expect(store.countHumanInputs(run.id)).toBe(1);
  });
});

describe('resolveCompleted', () => {
  it('closes open task_failure notes of tasks that finished (including via a -fix retry), and leaves the rest', async () => {
    const { resolveCompleted } = await import('../src/runner/escalation');
    const dir = mkdtempSync(join(tmpdir(), 'esc-'));
    const store = new Store(join(dir, 'f.db')); const run = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
    const a = store.addEscalation(run.id, { taskId: 't1', kind: 'task_failure', reason: 'x' });
    const b = store.addEscalation(run.id, { taskId: 't2', kind: 'task_failure', reason: 'x' });
    const c = store.addEscalation(run.id, { taskId: 't3', kind: 'other', reason: 'x' });
    expect(resolveCompleted(store, run.id, ['t1-fix1', 't3'])).toBe(1);
    const by = Object.fromEntries(store.listEscalations(run.id).map((e) => [e.id, e.status]));
    expect(by[a]).toBe('answered'); expect(by[b]).toBe('open'); expect(by[c]).toBe('open');
  });
});
