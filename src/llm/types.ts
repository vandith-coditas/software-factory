import type { ZodType, ZodTypeDef } from 'zod';
import type { ResolvedModel, Role } from '../config/types';

export interface Usage { inputTokens: number; outputTokens: number }
export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface ToolDef {
  name: string; description: string; schema: ZodType<any>; execute: (args: any) => Promise<string>;
}
export class SchemaError extends Error {}
export class LlmError extends Error {
  constructor(message: string, public status?: number, public retryAfterMs?: number) { super(message); }
}

/** Per-request pacing hooks the router hands to a backend so a multi-step agent loop is paced step by step. */
export interface Pace { before(estInputTokens: number): Promise<void>; after(u: Usage): void; abort(): void }

export interface ModelBackend {
  complete(m: ResolvedModel, req: { system: string; messages: ChatMessage[]; maxOutputTokens?: number }): Promise<{ text: string; usage: Usage }>;
  generateObject<T>(m: ResolvedModel, req: { system: string; prompt: string; schema: ZodType<T, ZodTypeDef, any> }): Promise<{ data: T; usage: Usage }>;
  runAgent(m: ResolvedModel, req: { system: string; prompt: string; tools: ToolDef[]; maxSteps: number; pace?: Pace; keepSteps?: number; cwd?: string; onStep?: (s: AgentStep) => void }): Promise<{ text: string; usage: Usage; steps: number }>;
  listModels?(p: { baseUrl: string; apiKey?: string }): Promise<string[]>;
}

/** One turn of an agent: the text it wrote and the tools it asked for. */
export interface AgentStep { index: number; text: string; toolCalls: { name: string; args: unknown }[] }
export interface ObjectReq<T> { label: string; system: string; prompt: string; schema: ZodType<T, ZodTypeDef, any> }
export interface AgentReq { label: string; system: string; prompt: string; tools: ToolDef[]; maxSteps: number; cwd?: string }
export interface Llm {
  object<T>(role: Role, req: ObjectReq<T>): Promise<{ data: T; usage: Usage }>;
  agent(role: Role, req: AgentReq): Promise<{ text: string; usage: Usage; steps: number }>;
}
