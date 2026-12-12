import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../src/config/service';
import { Store } from '../src/store/store';
import { EventBus } from '../src/events/bus';
import { Reporter } from '../src/reporter/reporter';

let config: ConfigService, store: Store, bus: EventBus, runId: string;
const sent: any[] = [];
const fetchFn = (async (_u: string, i: any) => { sent.push({ h: i.headers, b: JSON.parse(i.body) }); return { ok: true, status: 200 }; }) as any;
const mk = () => new Reporter({ store, bus, config, fetchFn });

beforeEach(() => {
  sent.length = 0;
  const dir = mkdtempSync(join(tmpdir(), 'repf-'));
  config = new ConfigService({ dir, env: {} }); config.patch({ reporter: { url: 'http://floor/api', token: 'tok', intervalSec: 1 } });
  store = new Store(join(dir, 'f.db')); bus = new EventBus(store);
  runId = store.createRun({ repo: '', requirement: 'r', workdir: '', branch: 'b' }).id;
  store.updateRun(runId, { status: 'running', stage: 'build' });
});

describe('Reporter -> Factory Floor', () => {
  it('sends pipeline once, then heartbeats, with the Bearer token', async () => {
    const r = mk(); await r.send(runId); await r.send(runId);
    expect(sent.map((s) => s.b.type)).toEqual(['pipeline', 'heartbeat', 'heartbeat']);
    expect(sent[0].h.Authorization).toBe('Bearer tok');
  });
  it('does not send anything without a token', async () => {
    config.patch({ reporter: { token: null } });
    expect(await mk().send(runId)).toBe(false);
    expect(sent).toHaveLength(0);
  });
  it('reports waiting_on_human while an escalation is open, and keeps heartbeating that run', async () => {
    store.addEscalation(runId, { taskId: 't1', kind: 'ambiguity', reason: 'which db?' });
    const r = mk();
    expect(r.activeRunIds()).toContain(runId);
    await r.send(runId);
    expect(sent.find((s) => s.b.type === 'heartbeat').b.status).toBe('waiting_on_human');
  });
  it('an interrupted run is not active, even with an open escalation, so the idle heartbeat can replace its stale tile', () => {
    store.addEscalation(runId, { taskId: 't1', kind: 'ambiguity', reason: 'which db?' });
    store.updateRun(runId, { status: 'interrupted' });
    expect(mk().activeRunIds()).not.toContain(runId);
  });
  it('sends done once on completion; resuming sends heartbeats again', async () => {
    const r = mk();
    store.updateRun(runId, { status: 'completed', stage: 'finished' });
    await r.send(runId); await r.send(runId);
    expect(sent.filter((s) => s.b.type === 'done')).toHaveLength(1);
    expect(r.activeRunIds()).not.toContain(runId);
    store.updateRun(runId, { status: 'running', stage: 'build' });
    await r.send(runId);
    expect(sent.at(-1).b.type).toBe('heartbeat');
    store.updateRun(runId, { status: 'completed', stage: 'finished' });
    await r.send(runId);
    expect(sent.filter((s) => s.b.type === 'done')).toHaveLength(2); // a later done replaces the earlier one
  });
  it('usage is a running total per model; human_interventions counts human inputs', async () => {
    config.patch({ pricing: { 'p:m': { inputPerM: 2, outputPerM: 0 } } });
    store.addMeter({ runId, role: 'builder', provider: 'p', model: 'm', label: 'a', inputTokens: 1_000_000, outputTokens: 4, ms: 1 });
    store.addMeter({ runId, role: 'builder', provider: 'p', model: 'm', label: 'b', inputTokens: 0, outputTokens: 6, ms: 1 });
    store.addHumanInput(runId, 'escalation_answer', 'x');
    await mk().send(runId);
    const hb = sent.find((s) => s.b.type === 'heartbeat').b;
    expect(hb.usage.by_model).toEqual([{ model: 'm', input_tokens: 1_000_000, output_tokens: 10, cache_read_tokens: 0, cost_usd: 2 }]);
    expect(hb.usage.llm_calls).toBe(2);
    expect(hb.human_interventions).toBe(1);
  });
  it('two runs keep separate state', async () => {
    const run2 = store.createRun({ repo: '', requirement: 'r2', workdir: '', branch: 'b' }).id;
    store.updateRun(run2, { status: 'running', stage: 'plan' });
    const r = mk(); await r.send(runId); await r.send(run2);
    expect(new Set(sent.map((s) => s.b.run_id))).toEqual(new Set([runId, run2]));
    expect(sent.filter((s) => s.b.type === 'pipeline')).toHaveLength(2);
  });
  it('the token never appears in events when delivery fails', async () => {
    config.patch({ reporter: { token: 'tok-secret-9' } });
    const r = new Reporter({ store, bus, config, fetchFn: (async () => { throw new Error('boom tok-secret-9'); }) as any });
    await r.send(runId);
    const ev = JSON.stringify(store.listEvents(runId, 0, 1000));
    expect(ev).toContain('reporter.error');
    expect(ev).not.toContain('tok-secret-9');
  });
});
