import { describe, it, expect, afterEach } from 'vitest';
import { z } from 'zod';
import { AiSdkBackend } from '../src/llm/aiBackend';
import { SchemaError } from '../src/llm/types';
import { startFakeOpenAI } from './helpers/fakeOpenAI';

let srv: Awaited<ReturnType<typeof startFakeOpenAI>> | undefined;
afterEach(async () => { await srv?.close(); srv = undefined; });
const model = (url: string) => ({ role: 'builder', provider: 'shared-qwen', model: 'fake-qwen', baseUrl: url, apiKey: 'qk-test', contextTokens: 32000, kind: 'openai' }) as any;
const ping = (calls: string[]) => [{ name: 'ping', description: 'ping', schema: z.object({ value: z.string() }), execute: async (a: any) => { calls.push(a.value); return 'pong'; } }];

describe('AiSdkBackend against an OpenAI-compatible server', () => {
  it('runs a tool call, sends the Bearer key, and reports usage', async () => {
    srv = await startFakeOpenAI(({ n }) => n === 0 ? { message: { tool_calls: [{ id: 'c1', name: 'ping', arguments: '{"value":"x"}' }] } } : { message: { content: 'DONE' } });
    const calls: string[] = [];
    const r = await new AiSdkBackend().runAgent(model(srv.url), { system: 's', prompt: 'p', maxSteps: 4, tools: ping(calls) });
    expect(calls).toEqual(['x']);
    expect(r.text).toBe('DONE');
    expect(r.usage.inputTokens).toBeGreaterThan(0);
    expect(srv.requests[0].auth).toBe('Bearer qk-test');
    expect(srv.requests[1].body.messages.some((m: any) => m.role === 'tool')).toBe(true);
  });
  it('returns structured output and shows the schema in the prompt', async () => {
    srv = await startFakeOpenAI(() => ({ message: { content: '{"ok":true}' } }));
    const r = await new AiSdkBackend().generateObject(model(srv.url), { system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }) });
    expect(r.data).toEqual({ ok: true });
    expect(JSON.stringify(srv.requests[0].body.messages)).toMatch(/JSON Schema/);
  });
  it('structured output survives <think> reasoning before the JSON', async () => {
    srv = await startFakeOpenAI(() => ({ message: { content: '<think>the user wants ok. {"ok": false} is wrong</think>\n{"ok":true}' } }));
    const r = await new AiSdkBackend().generateObject(model(srv.url), { system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }) });
    expect(r.data).toEqual({ ok: true });
  });
  it('maps a schema failure to SchemaError', async () => {
    srv = await startFakeOpenAI(() => ({ message: { content: '{"ok":"maybe"}' } }));
    await expect(new AiSdkBackend().generateObject(model(srv.url), { system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }) })).rejects.toBeInstanceOf(SchemaError);
  });
  it('maps 429 with retry-after to LlmError carrying the wait', async () => {
    srv = await startFakeOpenAI(() => ({ status: 429, headers: { 'retry-after': '3' }, error: 'Rate limit reached' }));
    await expect(new AiSdkBackend().generateObject(model(srv.url), { system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }) }))
      .rejects.toMatchObject({ status: 429, retryAfterMs: 3000 });
  });
  it('lists models from /models', async () => {
    srv = await startFakeOpenAI(() => ({}));
    expect(await new AiSdkBackend().listModels({ baseUrl: srv.url, apiKey: 'k' })).toEqual(['fake-qwen']);
  });
});
