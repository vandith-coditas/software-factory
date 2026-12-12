import type { HandoffRow, SpanNode } from '../api/types';

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)} m ${String(s % 60).padStart(2, '0')} s`;
}

export const AGENT_NAME: Record<string, string> = {
  discover: 'Discovery', spec: 'Spec writer', planner: 'Planner', builder: 'Builder', verify: 'Checks', merge: 'Merger',
  reviewer: 'Reviewer', fixplanner: 'Fix planner', user: 'You', tester: 'Tester',
};
export const agentName = (id: string) => AGENT_NAME[id] ?? id;

/** Handoffs grouped by who passed what to whom, in the order each pair first spoke. */
export function groupHandoffs(rows: HandoffRow[]): { key: string; from: string; to: string; items: HandoffRow[] }[] {
  const out = new Map<string, { key: string; from: string; to: string; items: HandoffRow[] }>();
  for (const r of rows) {
    const key = `${r.from}>${r.to}`;
    const g = out.get(key) ?? { key, from: r.from, to: r.to, items: [] };
    g.items.push(r); out.set(key, g);
  }
  return [...out.values()];
}

export function flattenSpans(nodes: SpanNode[], depth = 0): { node: SpanNode; depth: number }[] {
  return nodes.flatMap((n) => [{ node: n, depth }, ...flattenSpans(n.children, depth + 1)]);
}

export interface WaterfallRow { id: string; label: string; kind: SpanNode['kind']; depth: number; leftPct: number; widthPct: number; status: SpanNode['status']; durationMs?: number }

/** Bars for the trace waterfall. Spans with no end (a run killed mid-flight) extend to the end of the run; instant spans stay visible. */
export function waterfallRows(roots: SpanNode[], hideKinds: SpanNode['kind'][] = []): WaterfallRow[] {
  const flat = flattenSpans(roots).filter((x) => !hideKinds.includes(x.node.kind));
  if (!flat.length) return [];
  const start = Math.min(...flat.map((x) => x.node.startTs));
  const end = Math.max(...flat.map((x) => x.node.endTs ?? x.node.startTs));
  const span = Math.max(1, end - start);
  return flat.map(({ node, depth }) => {
    const e = node.endTs ?? end;
    return { id: node.spanId, label: node.name, kind: node.kind, depth, leftPct: ((node.startTs - start) / span) * 100, widthPct: Math.max(0.5, ((e - node.startTs) / span) * 100), status: node.status, durationMs: node.durationMs };
  });
}
