import type { FactoryEvent } from '../events/bus';
import { buildTree } from './tree';
import type { SpanNode } from './types';

export interface TranscriptItem {
  kind: 'prompt' | 'thought' | 'tool' | 'handoff' | 'verify' | 'commit' | 'merge' | 'attempt';
  ts: number; spanId?: string; title: string; detail?: string; blob?: string; ok?: boolean; from?: string; to?: string;
}

const subtree = (roots: SpanNode[], taskId: string): Map<string, SpanNode> => {
  const out = new Map<string, SpanNode>();
  const add = (n: SpanNode) => { out.set(n.spanId, n); n.children.forEach(add); };
  const find = (n: SpanNode) => { if (n.kind === 'task' && n.name === taskId) add(n); else n.children.forEach(find); };
  roots.forEach(find);
  return out;
};

/** What happened inside one task, in order: prompts, the model's text, each tool call with its result, checks, commits, merges and handoffs. */
export function buildTranscript(events: FactoryEvent[], taskId: string): TranscriptItem[] {
  const spans = subtree(buildTree(events), taskId);
  const items: TranscriptItem[] = [];
  for (const e of events) {
    const d = e.data as any;
    if (e.type === 'span.start') {
      const n = spans.get(d.spanId); if (!n) continue;
      if (n.kind === 'attempt') items.push({ kind: 'attempt', ts: e.ts, spanId: n.spanId, title: `Attempt ${n.attrs.attempt ?? ''}`.trim() });
    } else if (e.type === 'span.end') {
      const n = spans.get(d.spanId); if (!n) continue;
      if (n.kind === 'tool') items.push({ kind: 'tool', ts: e.ts, spanId: n.spanId, title: String(n.attrs.summary ?? n.name), blob: (n.attrs.diffBlob ?? n.attrs.resultBlob) as string | undefined, ok: n.attrs.ok !== false && n.status === 'ok' });
      else if (n.kind === 'check') items.push({ kind: 'verify', ts: e.ts, spanId: n.spanId, title: `${n.name} ${n.attrs.ok ? 'passed' : 'failed'}`, blob: n.attrs.outputBlob as string | undefined, ok: Boolean(n.attrs.ok) });
      else if (n.kind === 'commit') items.push({ kind: 'commit', ts: e.ts, spanId: n.spanId, title: n.attrs.sha ? `Committed ${String(n.attrs.sha).slice(0, 7)}` : 'Nothing to commit', ok: true });
      else if (n.kind === 'merge') items.push({ kind: 'merge', ts: e.ts, spanId: n.spanId, title: `Merge ${n.attrs.result ?? ''}`.trim(), ok: n.attrs.result === 'merged' });
    } else if (e.type === 'agent.thought') {
      if (!spans.has(d.spanId)) continue;
      items.push({ kind: 'thought', ts: e.ts, spanId: d.spanId, title: Array.isArray(d.toolNames) && d.toolNames.length ? `Thinking, then ${d.toolNames.join(', ')}` : 'Thinking', blob: d.textBlob });
    } else if (e.type === 'handoff') {
      const inTask = d.taskId === taskId || (d.parentId && spans.has(d.parentId));
      if (!inTask) continue;
      items.push({ kind: d.kind === 'prompt' ? 'prompt' : 'handoff', ts: e.ts, title: `${d.from} → ${d.to}: ${d.summary}`, blob: d.blob, from: d.from, to: d.to });
    }
  }
  return items;
}
