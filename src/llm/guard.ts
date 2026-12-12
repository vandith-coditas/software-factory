import type { ConfigService } from '../config/service';
import { ROLES, type ResolvedModel } from '../config/types';

type Probe = Pick<ResolvedModel, 'provider' | 'model' | 'baseUrl' | 'kind'>;
const MODEL_RE = /claude|opus|sonnet|haiku/i;
const PROVIDER_RE = /claude|anthropic/i;

export class RevealModeError extends Error {}

/** Why a model is not allowed in reveal mode, or undefined when it is fine. */
export function forbiddenReason(m: Probe): string | undefined {
  if (m.kind === 'claude-cli' || m.baseUrl.startsWith('claude-cli:')) return 'it runs the Claude CLI';
  if (PROVIDER_RE.test(m.provider)) return `its provider "${m.provider}" is a Claude provider`;
  if (/anthropic\.com/i.test(m.baseUrl)) return 'its endpoint is Anthropic';
  if (MODEL_RE.test(m.model)) return `the model id "${m.model}" is a Claude model`;
  return undefined;
}

export function assertAllowed(m: Probe): void {
  const why = forbiddenReason(m);
  if (why) throw new RevealModeError(`Reveal mode refuses ${m.provider}:${m.model}: ${why}. Switch this role to the shared Qwen model in Settings (Models per role), or turn reveal mode off.`);
}

export function revealProblems(config: ConfigService): { role: string; provider: string; model: string; reason: string }[] {
  const out: { role: string; provider: string; model: string; reason: string }[] = [];
  const check = (role: string, resolve: () => ResolvedModel) => {
    try { const m = resolve(); const reason = forbiddenReason(m); if (reason) out.push({ role, provider: m.provider, model: m.model, reason }); } catch { /* an unconfigured role is not a Claude problem */ }
  };
  for (const r of ROLES) check(r, () => config.resolveRole(r));
  config.get().fallback.forEach((f) => check('fallback', () => config.resolveModel(f.provider, f.model, 'default')));
  return out;
}
