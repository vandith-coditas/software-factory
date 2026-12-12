import type { ZodType, ZodTypeDef } from 'zod';
import type { ResolvedModel } from '../config/types';
import type { ChatMessage, ModelBackend, ToolDef } from './types';

/** Sends each call to the backend for the model's provider kind ('openai' by default). */
export class RoutingBackend implements ModelBackend {
  constructor(private byKind: Record<string, ModelBackend>, private fallback: ModelBackend) {}
  private pick(m: ResolvedModel): ModelBackend { return this.byKind[m.kind ?? 'openai'] ?? this.fallback; }

  complete(m: ResolvedModel, req: { system: string; messages: ChatMessage[]; maxOutputTokens?: number }) { return this.pick(m).complete(m, req); }
  generateObject<T>(m: ResolvedModel, req: { system: string; prompt: string; schema: ZodType<T, ZodTypeDef, any> }) { return this.pick(m).generateObject(m, req); }
  runAgent(m: ResolvedModel, req: { system: string; prompt: string; tools: ToolDef[]; maxSteps: number; cwd?: string }) { return this.pick(m).runAgent(m, req); }
  async listModels(p: { baseUrl: string; apiKey?: string }): Promise<string[]> {
    if (p.baseUrl.startsWith('claude-cli:')) return this.byKind['claude-cli']?.listModels?.(p) ?? ['haiku', 'sonnet', 'opus'];
    return this.fallback.listModels?.(p) ?? [];
  }
}
