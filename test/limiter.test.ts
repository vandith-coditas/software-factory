import { describe, it, expect } from 'vitest';
import { RateLimiter } from '../src/llm/limiter';

const mk = (limit: { tpm?: number; itpm?: number }) => {
  let now = 0; const sleeps: number[] = [];
  const l = new RateLimiter(() => undefined, () => now, async (ms) => { sleeps.push(ms); now += ms; });
  l.setTokenLimit('p', 'm', limit);
  return { l, sleeps, at: () => now, advance: (ms: number) => { now += ms; } };
};
const req = (inputTokens: number, outputTokens = 0) => ({ model: 'm', inputTokens, outputTokens });

describe('token window', () => {
  it('does not wait while under 90% of the budget', async () => {
    const { l, sleeps } = mk({ tpm: 1000 });
    await l.acquire('p', req(400, 100));
    expect(sleeps).toEqual([]);
  });
  it('waits until the oldest reservation leaves the one-minute window', async () => {
    const { l, sleeps, at } = mk({ tpm: 1000 });
    await l.acquire('p', req(400, 100)); // 500 of 900 used
    await l.acquire('p', req(400, 100)); // 1000 > 900: must wait for the first to expire
    expect(sleeps).toEqual([60000]);
    expect(at()).toBe(60000);
  });
  it('settle replaces the estimate with the real usage', async () => {
    const { l, sleeps } = mk({ tpm: 1000 });
    const r = await l.acquire('p', req(400, 100));
    r.settle({ inputTokens: 50, outputTokens: 20 }); // actually 70
    await l.acquire('p', req(400, 100)); // 70 + 500 <= 900
    expect(sleeps).toEqual([]);
  });
  it('release frees a reservation that never reached the provider', async () => {
    const { l, sleeps } = mk({ tpm: 1000 });
    const r = await l.acquire('p', req(800, 0));
    r.release();
    await l.acquire('p', req(800, 0));
    expect(sleeps).toEqual([]);
  });
  it('REVIEW FOCUS 1: a request bigger than the whole budget goes through on an empty window instead of waiting forever', async () => {
    const { l, sleeps } = mk({ tpm: 1000 });
    await l.acquire('p', req(5000, 0));
    expect(sleeps).toEqual([]);
  });
  it('input-only limits count input tokens, not output', async () => {
    const { l, sleeps } = mk({ itpm: 1000 });
    await l.acquire('p', req(400, 5000));
    await l.acquire('p', req(400, 5000)); // input 800 <= 900: no wait despite huge output
    expect(sleeps).toEqual([]);
    await l.acquire('p', req(400, 0));    // input 1200 > 900
    expect(sleeps.length).toBe(1);
  });
  it('limits are per provider and model', async () => {
    const { l, sleeps } = mk({ tpm: 1000 });
    await l.acquire('p', req(800));
    await l.acquire('p', { model: 'other', inputTokens: 800, outputTokens: 0 });
    expect(sleeps).toEqual([]);
  });
  it('without opts it is the old rpm and block behaviour only', async () => {
    let now = 0; const sleeps: number[] = [];
    const l = new RateLimiter(() => 60, () => now, async (ms) => { sleeps.push(ms); now += ms; });
    await l.acquire('p'); await l.acquire('p');
    expect(sleeps).toEqual([1000]);
  });
});

import { RateWaitError } from '../src/llm/limiter';

describe('maxWaitMs (lets the router fail over instead of waiting)', () => {
  it('throws RateWaitError instead of sleeping when the wait would exceed maxWaitMs', async () => {
    const { l, sleeps } = mk({ tpm: 1000 });
    await l.acquire('p', req(800, 0));
    await expect(l.acquire('p', { ...req(800, 0), maxWaitMs: 5000 })).rejects.toBeInstanceOf(RateWaitError);
    expect(sleeps).toEqual([]);
  });
  it('still waits when the wait is within maxWaitMs', async () => {
    const { l, sleeps, advance } = mk({ tpm: 1000 });
    await l.acquire('p', req(800, 0));
    advance(58000); // oldest entry leaves the window in 2s
    await l.acquire('p', { ...req(800, 0), maxWaitMs: 5000 });
    expect(sleeps.length).toBe(1);
  });
  it('a 429 block on one model does not delay another model of the same provider', async () => {
    let now = 0; const sleeps: number[] = [];
    const l = new RateLimiter(() => undefined, () => now, async (ms) => { sleeps.push(ms); now += ms; });
    l.block('p', 20000, 'a');
    await l.acquire('p', { model: 'b', inputTokens: 1, outputTokens: 0 });
    expect(sleeps).toEqual([]);
    await expect(l.acquire('p', { model: 'a', inputTokens: 1, outputTokens: 0, maxWaitMs: 5000 })).rejects.toBeInstanceOf(RateWaitError);
  });
});
