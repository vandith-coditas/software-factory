import { describe, it, expect } from 'vitest';
import { FloorClient } from '../src/reporter/floor';

const mk = (over: any = {}) => {
  const sent: any[] = []; const events: any[] = []; let t = 1_000_000; let respond: () => any = () => ({ ok: true, status: 200 });
  const c = new FloorClient({
    url: () => 'http://floor/api', token: () => 'tok-abc', now: () => t,
    fetchFn: (async (url: string, init: any) => { const r = respond(); if (r.throw) throw new Error('down tok-abc'); if (r.ok) sent.push({ url, init, body: JSON.parse(init.body) }); return r; }) as any,
    onEvent: (_run: string, type: string, data: any) => events.push({ type, data }), ...over,
  });
  return { c, sent, events, advance: (ms: number) => { t += ms; }, set: (f: () => any) => { respond = f; } };
};

describe('FloorClient', () => {
  it('sends Bearer auth and JSON content type', async () => {
    const { c, sent } = mk();
    expect(await c.send({ type: 'heartbeat', run_id: 'r1' })).toBe(true);
    expect(sent[0].init.headers).toMatchObject({ Authorization: 'Bearer tok-abc', 'Content-Type': 'application/json' });
  });
  it('does nothing without url or token', async () => {
    const { c, sent } = mk({ token: () => null });
    expect(await c.send({ type: 'heartbeat', run_id: 'r1' })).toBe(false);
    expect(sent).toHaveLength(0);
  });
  it('throttles to 30 per minute, queueing the rest', async () => {
    const { c, sent, advance } = mk();
    for (let i = 0; i < 35; i++) await c.send({ type: 'heartbeat', run_id: 'r' + i });
    expect(sent.length).toBe(30);
    advance(61_000);
    await c.send({ type: 'heartbeat', run_id: 'r99' });
    expect(sent.length).toBe(36);
  });
  it('429 backs off and keeps only the latest heartbeat per run', async () => {
    const { c, sent, set, advance } = mk();
    set(() => ({ ok: false, status: 429, headers: { get: () => '10' } }));
    await c.send({ type: 'heartbeat', run_id: 'r1', n: 1 });
    await c.send({ type: 'heartbeat', run_id: 'r1', n: 2 });
    set(() => ({ ok: true, status: 200 }));
    expect(sent).toHaveLength(0);
    advance(11_000);
    await c.send({ type: 'heartbeat', run_id: 'r1', n: 3 });
    expect(sent.map((s) => s.body.n)).toEqual([3]);
  });
  it('buffers while down, flushes when back, never drops done', async () => {
    const { c, sent, set } = mk();
    set(() => ({ throw: true }));
    await c.send({ type: 'heartbeat', run_id: 'r1', n: 1 });
    await c.send({ type: 'done', run_id: 'r1' });
    await c.send({ type: 'heartbeat', run_id: 'r1', n: 2 });
    set(() => ({ ok: true, status: 200 }));
    await c.send({ type: 'heartbeat', run_id: 'r1', n: 3 });
    expect(sent.map((s) => s.body.type + (s.body.n ?? ''))).toEqual(['done', 'heartbeat3']);
  });
  it('400 emits reporter.error with problems; 401 flags unauthorized once', async () => {
    const { c, events, set } = mk();
    set(() => ({ ok: false, status: 400, json: async () => ({ problems: ['stage not in stages'] }) }));
    await c.send({ type: 'heartbeat', run_id: 'r1' });
    expect(events.find((e) => e.type === 'reporter.error')?.data.problems).toEqual(['stage not in stages']);
    set(() => ({ ok: false, status: 401 }));
    await c.send({ type: 'heartbeat', run_id: 'r1' });
    await c.send({ type: 'heartbeat', run_id: 'r1' });
    expect(c.unauthorized).toBe(true);
    expect(events.filter((e) => e.type === 'reporter.unauthorized')).toHaveLength(1);
  });
  it('the token never appears in emitted events', async () => {
    const { c, events, set } = mk();
    set(() => ({ throw: true }));
    await c.send({ type: 'heartbeat', run_id: 'r1' });
    expect(events.length).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain('tok-abc');
  });
});
