import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRateLimit } from '../src/llm/ratelimit';
import { CapabilityStore } from '../src/llm/caps';

const TPM = 'Rate limit reached for model `openai/gpt-oss-120b` in organization `org_x` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Used 7000, Requested 2000. Please try again in 7.5s. Need more tokens?';
const ITPM = 'Rate limit reached for model `qwen/qwen3.8-27b` on input tokens per minute (ITPM): Limit 7000, Used 6500, Requested 900. Please try again in 3.2s.';
const DAY = 'Rate limit reached for model `m` on tokens per day (TPD): Limit 200000, Used 199000, Requested 5000. Please try again in 12m3s.';

describe('parseRateLimit', () => {
  it('reads a tokens-per-minute 429', () => {
    expect(parseRateLimit(TPM)).toEqual({ kind: 'tpm', limit: 8000, used: 7000, requested: 2000, retryAfterMs: 7500 });
  });
  it('reads an input-tokens-per-minute 429', () => {
    expect(parseRateLimit(ITPM)).toMatchObject({ kind: 'itpm', limit: 7000 });
  });
  it('REVIEW FOCUS 5: marks per-day limits as other so they are never learned as a per-minute budget', () => {
    expect(parseRateLimit(DAY)?.kind).toBe('other');
  });
  it('returns undefined for text with no structured limit', () => {
    expect(parseRateLimit('Rate limit reached. try again in 9s')).toBeUndefined();
  });
});

describe('CapabilityStore.patch', () => {
  it('stores learned limits without disturbing probed capabilities and persists them', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'caps-')), 'c.json');
    const m = { provider: 'groq', model: 'x' };
    const s = new CapabilityStore(file);
    s.set(m, { toolCalling: true, json: true, probedAt: 5 });
    s.patch(m, { tpm: 8000 });
    expect(s.get(m)).toMatchObject({ toolCalling: true, probedAt: 5, tpm: 8000 });
    expect(new CapabilityStore(file).get(m)?.tpm).toBe(8000);
  });
  it('patching an unprobed model creates an entry that still counts as unprobed', () => {
    const s = new CapabilityStore();
    s.patch({ provider: 'g', model: 'y' }, { itpm: 7000 });
    expect(s.get({ provider: 'g', model: 'y' })).toMatchObject({ itpm: 7000, probedAt: 0 });
  });
});
