export type SpanKind = 'stage' | 'task' | 'attempt' | 'llm' | 'tool' | 'verify' | 'check' | 'commit' | 'merge';
export type SpanAttrs = Record<string, string | number | boolean | undefined>;
export interface Emitter { emit(runId: string, type: string, data: Record<string, unknown>): unknown }
export interface SpanHandle { id: string; set(attrs: SpanAttrs): void; blob(text: string): string | undefined }
export interface HandoffInput { from: string; to: string; kind: string; summary: string; taskId?: string; content?: string }
export interface BlobPutter { put(runId: string, text: string): string | undefined }
export interface SpanNode {
  spanId: string; parentId: string | null; kind: SpanKind; name: string;
  startTs: number; endTs?: number; durationMs?: number;
  status: 'ok' | 'error' | 'cancelled'; attrs: SpanAttrs; error?: string; children: SpanNode[];
}
