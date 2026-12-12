import 'dotenv/config';
import { ConfigService } from '../src/config/service';
import { AiSdkBackend } from '../src/llm/aiBackend';
import { checkModel } from '../src/llm/check';
import { forbiddenReason } from '../src/llm/guard';
import type { Role } from '../src/config/types';

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const config = new ConfigService({ dir: arg('config-dir') ?? process.cwd() });
const role = (arg('role') ?? 'default') as Role;
const m = arg('provider') && arg('model') ? config.resolveModel(arg('provider')!, arg('model')!, role) : config.resolveRole(role);
console.log(`checking ${m.provider}:${m.model} at ${m.baseUrl}`);
const why = forbiddenReason(m);
if (config.get().revealMode && why) { console.log(`FAIL reveal mode refuses this model: ${why}`); process.exitCode = 2; } else {
  const r = await checkModel(new AiSdkBackend(), m);
  console.log(`tool call:  ${r.tool.ok ? 'PASS' : 'FAIL'}  ${r.tool.detail}`);
  console.log(`structured: ${r.structured.ok ? 'PASS' : 'FAIL'}  ${r.structured.detail}`);
  console.log(r.ok ? 'PASS' : 'FAIL');
  process.exitCode = r.ok ? 0 : 1;
}
