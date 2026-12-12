import { z } from 'zod';
import type { ResolvedModel } from '../config/types';
import type { Capabilities } from './caps';
import { LlmError, type ModelBackend } from './types';

export async function probeModel(backend: ModelBackend, m: ResolvedModel): Promise<Capabilities> {
  let toolCalling = false, json = false;
  let toolErr: unknown, jsonErr: unknown;
  try {
    let called = false;
    await backend.runAgent(m, {
      system: 'You are a test harness.', prompt: 'Call the ping tool once with value "x", then reply done.', maxSteps: 3,
      tools: [{ name: 'ping', description: 'Ping tool', schema: z.object({ value: z.string() }), execute: async () => { called = true; return 'pong'; } }],
    });
    toolCalling = called;
  } catch (e) { if (e instanceof LlmError && e.status === 429) throw e; toolCalling = false; toolErr = e; }
  try {
    const r = await backend.generateObject(m, { system: 'You are a test harness.', prompt: 'Return ok=true.', schema: z.object({ ok: z.boolean() }) });
    json = r.data.ok === true;
  } catch (e) { if (e instanceof LlmError && e.status === 429) throw e; json = false; jsonErr = e; }
  // Nothing worked at all (bad key, wrong URL, workspace not set): that says nothing about what the model can do, so do not report it as incapable.
  if (toolErr && jsonErr) throw toolErr;
  return { toolCalling, json, probedAt: Date.now() };
}
