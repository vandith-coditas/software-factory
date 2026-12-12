import { describe, expect, it } from 'vitest';
import { Tracer } from '../src/observability/tracer';

function rig() {
  const events: { runId: string; type: string; data: any }[] = [];
  const tracer = new Tracer({ emitter: { emit: (runId, type, data) => { events.push({ runId, type, data }); } } });
  return { events, tracer };
}

describe('Tracer', () => {
  it('emits start/end with parent links from async context', async () => {
    const { events, tracer } = rig();
    await tracer.span('r1', 'stage', 'build', {}, async () => {
      await tracer.span('r1', 'llm', 'build.t1', { role: 'builder' }, async (h) => { h.set({ tokens: 5 }); });
    });
    const starts = events.filter((e) => e.type === 'span.start').map((e) => e.data);
    const ends = events.filter((e) => e.type === 'span.end').map((e) => e.data);
    expect(starts[0].parentId).toBeNull();
    expect(starts[1].parentId).toBe(starts[0].spanId);
    expect(starts[0].spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(ends[0].attrs.tokens).toBe(5);
    expect(ends.every((e) => e.status === 'ok' && e.durationMs >= 0)).toBe(true);
  });
  it('records errors and rethrows the original error', async () => {
    const { events, tracer } = rig();
    await expect(tracer.span('r1', 'tool', 'x', {}, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    const end = events.find((e) => e.type === 'span.end')!.data;
    expect(end.status).toBe('error');
    expect(end.error).toBe('boom');
  });
  it('keeps parallel branches isolated', async () => {
    const { events, tracer } = rig();
    await Promise.all(['a', 'b'].map((n) => tracer.span('r1', 'task', n, {}, async () => {
      await new Promise((r) => setTimeout(r, n === 'a' ? 10 : 1));
      await tracer.span('r1', 'attempt', `${n}-attempt`, {}, async () => {});
    })));
    const starts = events.filter((e) => e.type === 'span.start').map((e) => e.data);
    for (const n of ['a', 'b']) {
      expect(starts.find((s) => s.name === `${n}-attempt`)!.parentId).toBe(starts.find((s) => s.name === n)!.spanId);
    }
  });
  it('never throws when the emitter fails, and reports degraded once', async () => {
    const seen: string[] = [];
    const tracer = new Tracer({ emitter: { emit: (_r, type) => { seen.push(type); if (type !== 'trace.degraded') throw new Error('bus down'); } } });
    expect(await tracer.span('r1', 'stage', 's', {}, async () => 42)).toBe(42);
    await tracer.span('r1', 'stage', 's2', {}, async () => 1);
    expect(seen.filter((t) => t === 'trace.degraded')).toHaveLength(1);
  });
  it('emits handoff under the current span', async () => {
    const { events, tracer } = rig();
    await tracer.span('r1', 'task', 't1', {}, async () => {
      tracer.handoff('r1', { from: 'verify', to: 'builder', kind: 'feedback', summary: '2 tests failed', taskId: 't1' });
    });
    const h = events.find((e) => e.type === 'handoff')!.data;
    expect(h).toMatchObject({ from: 'verify', to: 'builder', kind: 'feedback', summary: '2 tests failed', taskId: 't1' });
    expect(h.parentId).toMatch(/^[0-9a-f]{16}$/);
  });
});
