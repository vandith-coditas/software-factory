import type { ZodType, ZodTypeDef } from 'zod';
import type { ResolvedModel } from '../config/types';
import { SchemaError, type ChatMessage, type ModelBackend, type Pace, type ToolDef, type Usage } from './types';

const U: Usage = { inputTokens: 10, outputTokens: 5 };
type AgentFn = (req: { prompt: string; system: string; tools: ToolDef[]; pace?: Pace; cwd?: string }) => Promise<string> | string;

export class FakeBackend implements ModelBackend {
  objects: unknown[] = [];
  agents: AgentFn[] = [];
  completes: (string | Error)[] = [];
  calls: { kind: string; model: string; prompt?: string }[] = [];
  /** Usage reported for every call; tests raise it to exercise token pacing. */
  usage: Usage = U;
  queueObject(v: unknown) { this.objects.push(v); }
  queueAgent(fn: AgentFn) { this.agents.push(fn); }
  queueComplete(t: string | Error) { this.completes.push(t); }

  async complete(m: ResolvedModel, req: { system: string; messages: ChatMessage[] }) {
    this.calls.push({ kind: 'complete', model: m.model, prompt: req.messages[req.messages.length - 1]?.content });
    const t = this.completes.shift();
    if (t === undefined) throw new Error('FakeBackend: no queued complete');
    if (t instanceof Error) throw t;
    return { text: t, usage: this.usage };
  }
  async generateObject<T>(m: ResolvedModel, req: { system: string; prompt: string; schema: ZodType<T, ZodTypeDef, any> }) {
    this.calls.push({ kind: 'object', model: m.model, prompt: req.prompt });
    if (!this.objects.length) throw new Error('FakeBackend: no queued object');
    const v = this.objects.shift();
    if (v instanceof Error) throw v;
    const parsed = req.schema.safeParse(v);
    if (!parsed.success) throw new SchemaError(`invalid output: ${parsed.error.message}`);
    return { data: parsed.data, usage: this.usage };
  }
  async runAgent(m: ResolvedModel, req: { system: string; prompt: string; tools: ToolDef[]; maxSteps: number; pace?: Pace; keepSteps?: number; cwd?: string; onStep?: (s: import('./types').AgentStep) => void }) {
    this.calls.push({ kind: 'agent', model: m.model, prompt: req.prompt });
    const fn = this.agents.shift();
    if (!fn) throw new Error('FakeBackend: no queued agent');
    const text = await fn(req);
    return { text, usage: this.usage, steps: 1 };
  }
}
