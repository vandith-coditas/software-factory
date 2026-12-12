import { z } from 'zod';
import type { ResolvedModel } from '../config/types';
import { scrub } from '../util/scrub';
import type { ModelBackend } from './types';

export interface CheckPart { ok: boolean; detail: string }
export interface CheckResult { tool: CheckPart; structured: CheckPart; ok: boolean }

export async function checkModel(backend: ModelBackend, m: ResolvedModel): Promise<CheckResult> {
  const tool = await (async (): Promise<CheckPart> => {
    try {
      let called = false;
      await backend.runAgent(m, { system: 'You are a test harness.', prompt: 'Call the ping tool once with value "x", then reply done.', maxSteps: 3,
        tools: [{ name: 'ping', description: 'Ping tool', schema: z.object({ value: z.string() }), execute: async () => { called = true; return 'pong'; } }] });
      return called ? { ok: true, detail: 'tool was called' } : { ok: false, detail: 'the model answered without calling the tool' };
    } catch (e) { return { ok: false, detail: scrub((e as Error).message).slice(0, 300) }; }
  })();
  const structured = await (async (): Promise<CheckPart> => {
    try {
      const r = await backend.generateObject(m, { system: 'You are a test harness.', prompt: 'Return ok=true.', schema: z.object({ ok: z.boolean() }) });
      return r.data.ok === true ? { ok: true, detail: 'valid JSON matching the schema' } : { ok: false, detail: 'JSON did not say ok=true' };
    } catch (e) { return { ok: false, detail: scrub((e as Error).message).slice(0, 300) }; }
  })();
  return { tool, structured, ok: tool.ok && structured.ok };
}
