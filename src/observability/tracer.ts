import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import type { BlobPutter, Emitter, HandoffInput, SpanAttrs, SpanHandle, SpanKind } from './types';

export class Tracer {
  private als = new AsyncLocalStorage<string>();
  private degraded = false;
  constructor(private deps: { emitter: Emitter; blobs?: BlobPutter }) {}

  private safe(runId: string, type: string, data: Record<string, unknown>): void {
    try { this.deps.emitter.emit(runId, type, data); }
    catch (e) {
      if (this.degraded) return;
      this.degraded = true;
      try { this.deps.emitter.emit(runId, 'trace.degraded', { reason: (e as Error).message }); } catch { /* give up silently */ }
    }
  }

  blob(runId: string, text: string): string | undefined {
    try { return this.deps.blobs?.put(runId, text); } catch { return undefined; }
  }

  currentSpan(): string | null { return this.als.getStore() ?? null; }

  async span<T>(runId: string, kind: SpanKind, name: string, attrs: SpanAttrs, fn: (h: SpanHandle) => Promise<T>): Promise<T> {
    const spanId = randomBytes(8).toString('hex');
    const parentId = this.als.getStore() ?? null;
    const t0 = Date.now();
    const out: SpanAttrs = {};
    this.safe(runId, 'span.start', { spanId, parentId, kind, name, attrs });
    const handle: SpanHandle = { id: spanId, set: (a) => { Object.assign(out, a); }, blob: (text) => this.blob(runId, text) };
    try {
      const v = await this.als.run(spanId, () => fn(handle));
      this.safe(runId, 'span.end', { spanId, status: 'ok', durationMs: Date.now() - t0, attrs: out });
      return v;
    } catch (e) {
      this.safe(runId, 'span.end', { spanId, status: 'error', durationMs: Date.now() - t0, attrs: out, error: (e as Error).message });
      throw e;
    }
  }

  handoff(runId: string, h: HandoffInput): void {
    const blob = h.content === undefined ? undefined : this.blob(runId, h.content);
    this.safe(runId, 'handoff', { from: h.from, to: h.to, kind: h.kind, summary: h.summary, taskId: h.taskId, blob, parentId: this.als.getStore() ?? null });
  }
}
