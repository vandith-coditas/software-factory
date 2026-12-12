import type { FactoryEvent } from '../events/bus';
import type { SpanAttrs, SpanNode } from './types';

export interface HandoffRow { ts: number; from: string; to: string; kind: string; summary: string; taskId?: string; blob?: string; parentId: string | null }

export function buildTree(events: FactoryEvent[]): SpanNode[] {
  const nodes = new Map<string, SpanNode>();
  const roots: SpanNode[] = [];
  for (const e of events) {
    const d = e.data as any;
    if (e.type === 'span.start') {
      const n: SpanNode = { spanId: d.spanId, parentId: d.parentId ?? null, kind: d.kind, name: d.name, startTs: e.ts, status: 'cancelled', attrs: { ...(d.attrs ?? {}) }, children: [] };
      nodes.set(n.spanId, n);
      const parent = n.parentId ? nodes.get(n.parentId) : undefined;
      (parent ? parent.children : roots).push(n);
    } else if (e.type === 'span.end') {
      const n = nodes.get(d.spanId); if (!n) continue;
      n.status = d.status === 'error' ? 'error' : 'ok'; n.endTs = e.ts; n.durationMs = d.durationMs; n.error = d.error;
      Object.assign(n.attrs, d.attrs ?? {});
    }
  }
  return roots;
}

export function handoffsOf(events: FactoryEvent[]): HandoffRow[] {
  return events.filter((e) => e.type === 'handoff').map((e) => { const d = e.data as any; return { ts: e.ts, from: d.from, to: d.to, kind: d.kind, summary: d.summary, taskId: d.taskId, blob: d.blob, parentId: d.parentId ?? null }; });
}

export function toJsonl(events: FactoryEvent[]): string {
  const lines: string[] = [];
  const walk = (n: SpanNode, runId: string) => {
    lines.push(JSON.stringify({ traceId: runId, spanId: n.spanId, parentId: n.parentId, name: n.name, kind: n.kind, startTime: n.startTs, endTime: n.endTs ?? null, status: n.status, attributes: n.attrs as SpanAttrs }));
    n.children.forEach((c) => walk(c, runId));
  };
  const runId = events[0]?.runId ?? '';
  buildTree(events).forEach((r) => walk(r, runId));
  for (const h of handoffsOf(events)) lines.push(JSON.stringify({ type: 'handoff', traceId: runId, ...h }));
  return lines.length ? `${lines.join('\n')}\n` : '';
}
