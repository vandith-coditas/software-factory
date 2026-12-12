import { parseRetryAfter } from './aiBackend';

export interface RateLimitInfo { kind: 'tpm' | 'itpm' | 'rpm' | 'other'; limit: number; used: number; requested: number; retryAfterMs?: number }

/** Groq style: "... on tokens per minute (TPM): Limit 8000, Used 7000, Requested 2000. Please try again in 7.5s." */
export function parseRateLimit(message: string): RateLimitInfo | undefined {
  const m = /on\s+(input tokens|tokens|requests)\s+per\s+(minute|hour|day)\b[^:]*:\s*Limit\s+(\d+),\s*Used\s+(\d+),\s*Requested\s+(\d+)/i.exec(message);
  if (!m) return undefined;
  const per = m[2].toLowerCase();
  const what = m[1].toLowerCase();
  const kind = per !== 'minute' ? 'other' : what === 'input tokens' ? 'itpm' : what === 'tokens' ? 'tpm' : 'rpm';
  return { kind, limit: Number(m[3]), used: Number(m[4]), requested: Number(m[5]), retryAfterMs: parseRetryAfter(message) };
}
