import type { Tracer } from './tracer';
import type { HandoffInput, SpanAttrs, SpanHandle, SpanKind } from './types';

type TraceCtx = { runId: string; tracer?: Tracer };
const NOOP: SpanHandle = { id: '', set: () => {}, blob: () => undefined };

export function spanOf<T>(ctx: TraceCtx, kind: SpanKind, name: string, attrs: SpanAttrs, fn: (h: SpanHandle) => Promise<T>): Promise<T> {
  return ctx.tracer ? ctx.tracer.span(ctx.runId, kind, name, attrs, fn) : fn(NOOP);
}
export function handoffOf(ctx: TraceCtx, h: HandoffInput): void { ctx.tracer?.handoff(ctx.runId, h); }
