import { describe, it, expect } from 'vitest';
import { FakeBackend } from '../src/llm/fake';
import { probeModel } from '../src/llm/probe';
import { LlmError } from '../src/llm/types';

const m = { role: 'builder', provider: 'p', model: 'm', baseUrl: 'http://x', contextTokens: 32000 } as const;

describe('probeModel', () => {
  it('detects native tool calling and json', async () => {
    const f = new FakeBackend();
    f.queueAgent(async (req) => { await req.tools[0].execute({ value: 'x' }); return 'done'; });
    f.queueObject({ ok: true });
    const c = await probeModel(f, { ...m });
    expect(c).toMatchObject({ toolCalling: true, json: true });
  });
  it('marks tool calling false when the tool is never invoked', async () => {
    const f = new FakeBackend();
    f.queueAgent(async () => 'I will not call tools');
    f.queueObject({ ok: true });
    expect((await probeModel(f, { ...m })).toolCalling).toBe(false);
  });
  it('REVIEW FOCUS 4: rethrows a rate limit instead of reporting the model as incapable', async () => {
    const f = new FakeBackend();
    f.queueAgent(async () => { throw new LlmError('Rate limit reached', 429, 1000); });
    await expect(probeModel(f, { ...m })).rejects.toThrow(/Rate limit/);
  });
  it('when every call fails the probe learns nothing about capability, so it rethrows instead of reporting both false', async () => {
    const f = new FakeBackend();
    f.queueAgent(async () => { throw new LlmError('This API key is not scoped to a workspace', 400); });
    f.queueObject(new LlmError('This API key is not scoped to a workspace', 400));
    await expect(probeModel(f, { ...m })).rejects.toThrow(/not scoped to a workspace/);
  });
  it('a model that answers but lacks one feature is reported as lacking only that feature', async () => {
    const f = new FakeBackend();
    f.queueAgent(async () => { throw new LlmError('tools unsupported', 400); });
    f.queueObject({ ok: true });
    expect(await probeModel(f, { ...m })).toMatchObject({ toolCalling: false, json: true });
  });
});
