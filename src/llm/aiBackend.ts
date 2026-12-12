import { APICallError, NoObjectGeneratedError, extractReasoningMiddleware, generateObject, generateText, stepCountIs, tool, wrapLanguageModel, zodSchema } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { ZodType, ZodTypeDef } from 'zod';
import type { ResolvedModel } from '../config/types';
import { estimateTokens, pruneMessages, stripReasoning } from './messages';
import { LlmError, SchemaError, type AgentStep, type ChatMessage, type ModelBackend, type Pace, type ToolDef, type Usage } from './types';

const usage = (u: any): Usage => ({ inputTokens: u?.inputTokens ?? 0, outputTokens: u?.outputTokens ?? 0 });

function mapError(e: unknown): Error {
  if (NoObjectGeneratedError.isInstance(e)) return new SchemaError(e.message);
  if (APICallError.isInstance(e)) {
    const ra = Number((e.responseHeaders ?? {})['retry-after']);
    return new LlmError(e.message, e.statusCode, Number.isFinite(ra) && ra > 0 ? ra * 1000 : parseRetryAfter(e.message));
  }
  return e instanceof Error ? e : new Error(String(e));
}

export class AiSdkBackend implements ModelBackend {
  constructor(private modelFactory?: (m: ResolvedModel) => any) {}
  private model(m: ResolvedModel) {
    if (this.modelFactory) return this.modelFactory(m);
    const base = createOpenAICompatible({ name: m.provider, baseURL: m.baseUrl, apiKey: m.apiKey }).chatModel(m.model);
    return wrapLanguageModel({ model: base as any, middleware: extractReasoningMiddleware({ tagName: 'think' }) }); // Qwen3-style <think> blocks become reasoning, not content
  }
  async complete(m: ResolvedModel, req: { system: string; messages: ChatMessage[]; maxOutputTokens?: number }) {
    try {
      const r = await generateText({ model: this.model(m), system: req.system, messages: req.messages, maxOutputTokens: req.maxOutputTokens, maxRetries: 0 });
      return { text: r.text, usage: usage(r.usage) };
    } catch (e) { throw mapError(e); }
  }
  async generateObject<T>(m: ResolvedModel, req: { system: string; prompt: string; schema: ZodType<T, ZodTypeDef, any> }) {
    try {
      const r = await generateObject({ model: this.model(m), system: schemaInstruction(req.system, req.schema), prompt: req.prompt, schema: req.schema as any, maxRetries: 0 });
      return { data: r.object as T, usage: usage(r.usage) };
    } catch (e) { throw mapError(e); }
  }
  async runAgent(m: ResolvedModel, req: { system: string; prompt: string; tools: ToolDef[]; maxSteps: number; pace?: Pace; keepSteps?: number; onStep?: (s: AgentStep) => void }) {
    const tools = Object.fromEntries(req.tools.map((t) => [t.name, tool({
      description: t.description, inputSchema: t.schema as any,
      execute: async (args: any) => { try { return await t.execute(args); } catch (e) { return `error: ${(e as Error).message}`; } },
    })]));
    let stepIndex = 0;
    const overhead = estimateTokens(req.system) + req.tools.reduce((n, t) => n + estimateTokens(t.name + t.description) + 120, 0);
    try {
      const r = await generateText({ model: this.model(m), system: req.system, prompt: req.prompt, tools, stopWhen: stepCountIs(req.maxSteps), maxRetries: 0,
        prepareStep: async ({ messages }: { messages: any[] }) => {
          const clean = pruneMessages(stripReasoning(messages), req.keepSteps ?? 3);
          await req.pace?.before(overhead + estimateTokens(JSON.stringify(clean)));
          return { messages: clean };
        },
        onStepFinish: (s: any) => {
          req.pace?.after(usage(s.usage));
          try { req.onStep?.({ index: stepIndex++, text: String(s.text ?? ''), toolCalls: (s.toolCalls ?? []).map((c: any) => ({ name: String(c.toolName), args: c.input ?? c.args })) }); } catch { /* observing never breaks the agent */ }
        },
      } as any);
      return { text: r.text, usage: usage((r as any).totalUsage ?? r.usage), steps: r.steps.length };
    } catch (e) { req.pace?.abort(); throw mapError(e); }
  }
  async listModels(p: { baseUrl: string; apiKey?: string }): Promise<string[]> {
    const res = await fetch(`${p.baseUrl.replace(/\/$/, '')}/models`, { headers: p.apiKey ? { Authorization: `Bearer ${p.apiKey}` } : {} });
    if (!res.ok) throw new LlmError(`models request failed: ${res.status}`, res.status);
    const j: any = await res.json();
    return (j.data ?? []).map((x: any) => x.id as string);
  }
}

/** JSON mode alone never tells the model the field names or types, and some providers (Groq) reject a prompt that never mentions JSON. Always spell the schema out. */
export function schemaInstruction(system: string, schema: ZodType<any, ZodTypeDef, any>): string {
  const js = JSON.stringify(zodSchema(schema as any).jsonSchema);
  return `${system}\n\nRespond with a single JSON object and nothing else (no prose, no code fences). It must validate against this JSON Schema exactly; use the exact field names and types, and plain strings where the schema says string:\n${js}`;
}

/** Providers often put the wait only in the message ("Please try again in 9.3225s"), not in a retry-after header. */
export function parseRetryAfter(message: string): number | undefined {
  const m = /try again in\s+(?:(\d+)m(?!s))?\s*(?:(\d+(?:\.\d+)?)s)?\s*(?:(\d+)ms)?/i.exec(message);
  if (!m || (!m[1] && !m[2] && !m[3])) return undefined;
  return Math.ceil(Number(m[1] ?? 0) * 60000 + Number(m[2] ?? 0) * 1000 + Number(m[3] ?? 0));
}
