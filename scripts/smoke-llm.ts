// Live probe result for openai/gpt-oss-120b: not recorded (manual smoke skipped; no GROQ_API_KEY available). AI SDK 7.1.4.
import 'dotenv/config';
import { z } from 'zod';
import { ConfigService } from '../src/config/service';
import { AiSdkBackend } from '../src/llm/aiBackend';
import { probeModel } from '../src/llm/probe';

const config = new ConfigService({ dir: process.cwd() });
const m = config.resolveRole('default');
const be = new AiSdkBackend();
console.log('models:', (await be.listModels({ baseUrl: m.baseUrl, apiKey: m.apiKey })).slice(0, 10));
console.log('probe:', await probeModel(be, m));
console.log('object:', (await be.generateObject(m, { system: 'x', prompt: 'Return ok=true', schema: z.object({ ok: z.boolean() }) })).data);
