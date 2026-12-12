import { it, expect, afterEach } from 'vitest';
import { AiSdkBackend } from '../src/llm/aiBackend';
import { checkModel } from '../src/llm/check';
import { registerSecret } from '../src/util/scrub';
import { startFakeOpenAI } from './helpers/fakeOpenAI';

let srv: Awaited<ReturnType<typeof startFakeOpenAI>> | undefined;
afterEach(async () => { await srv?.close(); srv = undefined; });
const model = (url: string) => ({ role: 'default', provider: 'shared-qwen', model: 'fake-qwen', baseUrl: url, apiKey: 'qk-secret-7', contextTokens: 32000, kind: 'openai' }) as any;

it('passes when the model calls the tool and returns valid JSON', async () => {
  srv = await startFakeOpenAI(({ body }) => {
    const isTool = Array.isArray(body.tools) && body.tools.length > 0;
    if (isTool) return !body.messages.some((m: any) => m.role === 'tool') ? { message: { tool_calls: [{ id: 'c1', name: 'ping', arguments: '{"value":"x"}' }] } } : { message: { content: 'done' } };
    return { message: { content: '{"ok":true}' } };
  });
  const r = await checkModel(new AiSdkBackend(), model(srv.url));
  expect(r).toMatchObject({ ok: true, tool: { ok: true }, structured: { ok: true } });
});
it('fails with a readable reason when the model ignores tools, and never leaks the key', async () => {
  registerSecret('qk-secret-7');
  srv = await startFakeOpenAI(({ body }) => (body.tools?.length ? { status: 400, error: 'tools are not supported; key qk-secret-7' } : { message: { content: '{"ok":true}' } }));
  const r = await checkModel(new AiSdkBackend(), model(srv.url));
  expect(r.ok).toBe(false);
  expect(r.tool.ok).toBe(false);
  expect(r.structured.ok).toBe(true);
  expect(JSON.stringify(r)).not.toContain('qk-secret-7');
});
