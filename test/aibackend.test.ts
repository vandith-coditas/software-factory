import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { MockLanguageModelV4 } from 'ai/test';
import { AiSdkBackend } from '../src/llm/aiBackend';

const m = { role: 'builder', provider: 'p', model: 'm', baseUrl: 'http://x', contextTokens: 32000 } as any;
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };

describe('AiSdkBackend.runAgent', () => {
  it('does not echo reasoning parts back to a provider that rejects them', async () => {
    let calls = 0; let settled = 0; let reserved = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async (opts: any) => {
        calls++;
        const echoed = opts.prompt.some((x: any) => x.role === 'assistant' && Array.isArray(x.content) && x.content.some((p: any) => p.type === 'reasoning'));
        if (echoed) throw new Error('reasoning_content is unsupported');
        if (calls === 1) {
          return { content: [{ type: 'reasoning', text: 'let me think' }, { type: 'tool-call', toolCallId: 'c1', toolName: 'ping', input: JSON.stringify({ value: 'x' }) }], finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] } as any;
        }
        return { content: [{ type: 'text', text: 'DONE' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] } as any;
      },
    });
    const backend = new AiSdkBackend(() => model);
    const r = await backend.runAgent(m, {
      system: 's', prompt: 'p', maxSteps: 5,
      pace: { before: async () => { reserved++; }, after: () => { settled++; }, abort: () => {} },
      tools: [{ name: 'ping', description: 'ping', schema: z.object({ value: z.string() }), execute: async () => 'pong' }],
    });
    expect(r.text).toBe('DONE');
    expect(calls).toBe(2);
    expect(reserved).toBe(2);
    expect(settled).toBe(2);
  });
});
