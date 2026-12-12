import { describe, expect, it } from 'vitest';
import { flattenSpans, formatDuration, groupHandoffs, waterfallRows } from '../ui/src/lib/traceDerive';

const span = (id: string, parent: string | null, startTs: number, endTs: number | undefined, children: any[] = [], kind = 'stage') =>
  ({ spanId: id, parentId: parent, kind, name: id, startTs, endTs, durationMs: endTs === undefined ? undefined : endTs - startTs, status: endTs === undefined ? 'cancelled' : 'ok', attrs: {}, children }) as any;

describe('traceDerive', () => {
  it('formats durations', () => {
    expect(formatDuration(850)).toBe('850 ms');
    expect(formatDuration(12_400)).toBe('12.4 s');
    expect(formatDuration(185_000)).toBe('3 m 05 s');
    expect(formatDuration(undefined)).toBe('');
  });
  it('groups handoffs by pair, in first-seen order', () => {
    const rows = [{ from: 'a', to: 'b' }, { from: 'c', to: 'd' }, { from: 'a', to: 'b' }] as any;
    const g = groupHandoffs(rows);
    expect(g.map((x) => [x.key, x.items.length])).toEqual([['a>b', 2], ['c>d', 1]]);
  });
  it('flattens depth first with depth', () => {
    const t = [span('a', null, 0, 100, [span('b', 'a', 10, 20, [span('c', 'b', 12, 15)]), span('d', 'a', 30, 40)])];
    expect(flattenSpans(t).map((x) => [x.node.spanId, x.depth])).toEqual([['a', 0], ['b', 1], ['c', 2], ['d', 1]]);
  });
  it('waterfall: percentages, minimum width, cancelled spans reach the end', () => {
    const t = [span('a', null, 0, 1000, [span('b', 'a', 500, 500), span('c', 'a', 900, undefined)])];
    const rows = waterfallRows(t);
    expect(rows[0]).toMatchObject({ leftPct: 0, widthPct: 100 });
    expect(rows[1].leftPct).toBe(50);
    expect(rows[1].widthPct).toBe(0.5);
    expect(rows[2].leftPct).toBe(90);
    expect(rows[2].widthPct).toBeCloseTo(10);
    expect(rows[2].status).toBe('cancelled');
  });
  it('waterfall can hide noisy kinds', () => {
    const t = [span('a', null, 0, 10, [span('b', 'a', 1, 2, [], 'tool')])];
    expect(waterfallRows(t, ['tool']).map((r) => r.id)).toEqual(['a']);
  });
});
