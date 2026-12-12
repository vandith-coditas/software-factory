import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/store';
import { EventBus, Meter, scrub } from '../src/events/bus';

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bus-'));
  const store = new Store(join(dir, 'f.db'));
  const run = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
  return { dir, store, run };
};

describe('EventBus', () => {
  it('persists, appends jsonl, notifies subscribers', () => {
    const { dir, store, run } = setup();
    const bus = new EventBus(store, join(dir, 'events.jsonl'));
    const seen: string[] = [];
    bus.subscribe((e) => seen.push(e.type));
    bus.emit(run.id, 'stage.started', { stage: 'discover' });
    expect(seen).toEqual(['stage.started']);
    expect(store.listEvents(run.id)).toHaveLength(1);
    expect(readFileSync(join(dir, 'events.jsonl'), 'utf8')).toContain('stage.started');
  });
  it('scrubs keys from event data', () => {
    const { store, run } = setup();
    const bus = new EventBus(store);
    bus.emit(run.id, 'x', { msg: 'failed with key gsk_abcdefghijklmnopqrstuvwx and Bearer abc.def-ghi' });
    const d = JSON.stringify(store.listEvents(run.id)[0].data);
    expect(d).not.toContain('gsk_abcdefghijkl');
    expect(d).not.toContain('abc.def-ghi');
  });
  it('a throwing subscriber does not break emit', () => {
    const { store, run } = setup();
    const bus = new EventBus(store);
    bus.subscribe(() => { throw new Error('boom'); });
    expect(() => bus.emit(run.id, 'x')).not.toThrow();
  });
  it('scrub leaves normal text', () => expect(scrub('hello world')).toBe('hello world'));
});

describe('Meter', () => {
  it('records usage into the store', () => {
    const { store, run } = setup();
    new Meter(store).record({ runId: run.id, role: 'fast', provider: 'g', model: 'm', label: 'l', usage: { inputTokens: 3, outputTokens: 4 }, ms: 9 });
    expect(store.meterTotals(run.id).outputTokens).toBe(4);
  });
});
