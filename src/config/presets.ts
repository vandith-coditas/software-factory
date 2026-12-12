import type { ConfigService } from './service';
import { ROLES } from './types';

export const SHARED_QWEN = 'shared-qwen';

export function applySharedQwen(config: ConfigService, p: { baseUrl: string; apiKey?: string; model: string; contextTokens?: number; rpm?: number }): void {
  const ref = { provider: SHARED_QWEN, model: p.model, contextTokens: p.contextTokens ?? 32000 };
  config.patch({
    providers: { [SHARED_QWEN]: { baseUrl: p.baseUrl, kind: 'openai', ...(p.apiKey ? { apiKey: p.apiKey } : {}), ...(p.rpm ? { rpm: p.rpm } : {}) } }, // omitted apiKey keeps the stored one
    models: Object.fromEntries(ROLES.map((r) => [r, ref])),
  });
}
