import { describe, expect, it } from 'vitest';
import { buildTree, toJsonl } from '../src/observability/tree';
import { buildTranscript } from '../src/observability/transcript';

const ev = (id: number, type: string, data: any) => ({ id, runId: 'r', ts: id * 10, type, data });
const A = 'aaaaaaaaaaaaaaaa', B = 'bbbbbbbbbbbbbbbb', C = 'cccccccccccccccc', D = 'dddddddddddddddd';

describe('buildTree', () => {
  const events = [
    ev(1, 'span.start', { spanId: A, parentId: null, kind: 'stage', name: 'build', attrs: {} }),
    ev(2, 'span.start', { spanId: B, parentId: A, kind: 'llm', name: 'build.t1', attrs: { role: 'builder' } }),
    ev(3, 'span.end', { spanId: B, status: 'ok', durationMs: 5, attrs: { tokensIn: 3 } }),
  ];
  it('nests children and merges end attrs', () => {
    const [root] = buildTree(events);
    expect(root.children[0].attrs).toMatchObject({ role: 'builder', tokensIn: 3 });
    expect(root.children[0].status).toBe('ok');
  });
  it('marks spans with no end as cancelled', () => { expect(buildTree(events)[0].status).toBe('cancelled'); });
  it('exports jsonl: one parseable line per span', () => {
    const lines = toJsonl(events).trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0].traceId).toBe('r');
  });
});

describe('buildTranscript', () => {
  const events = [
    ev(1, 'span.start', { spanId: A, parentId: null, kind: 'task', name: 't1', attrs: {} }),
    ev(2, 'span.start', { spanId: B, parentId: A, kind: 'attempt', name: 'attempt-1', attrs: { attempt: 1 } }),
    ev(3, 'handoff', { from: 'planner', to: 'builder', kind: 'prompt', summary: 'Prompt for t1', taskId: 't1', blob: 'x', parentId: B }),
    ev(4, 'span.start', { spanId: C, parentId: B, kind: 'tool', name: 'write_file', attrs: { summary: 'wrote a.js' } }),
    ev(5, 'span.end', { spanId: C, status: 'ok', durationMs: 1, attrs: { ok: true, diffBlob: 'd' } }),
    ev(6, 'span.end', { spanId: B, status: 'ok', durationMs: 9, attrs: {} }),
    ev(7, 'span.start', { spanId: D, parentId: null, kind: 'task', name: 't2', attrs: {} }),
    ev(8, 'span.start', { spanId: 'eeeeeeeeeeeeeeee', parentId: D, kind: 'tool', name: 'write_file', attrs: { summary: 'wrote other' } }),
    ev(9, 'span.end', { spanId: 'eeeeeeeeeeeeeeee', status: 'ok', durationMs: 1, attrs: { ok: true } }),
  ];
  it('lists one task in order and excludes other tasks', () => {
    const items = buildTranscript(events as any, 't1');
    expect(items.map((i) => i.kind)).toEqual(['attempt', 'prompt', 'tool']);
    expect(items[2]).toMatchObject({ title: 'wrote a.js', blob: 'd', ok: true });
  });
});
