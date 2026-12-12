import { sleep as realSleep } from '../util/text';
import type { Usage } from './types';

export interface TokenLimit { tpm?: number; itpm?: number }
export interface Reservation { settle(actual: Usage): void; release(): void }
export interface AcquireOpts { model: string; inputTokens: number; outputTokens: number; onWait?: (ms: number) => void; /** If waiting would take longer than this, throw RateWaitError so the caller can fail over instead. */ maxWaitMs?: number }

/** Thrown by acquire() when the wait would exceed maxWaitMs. */
export class RateWaitError extends Error {
  constructor(public waitMs: number) { super(`rate limit: would wait ${Math.ceil(waitMs / 1000)}s`); }
}

interface Entry { t: number; input: number; total: number }
const WINDOW_MS = 60000;
const BUDGET = 0.9;
const NOOP: Reservation = { settle() {}, release() {} };

export class RateLimiter {
  private nextAt = new Map<string, number>();
  private blockedUntil = new Map<string, number>();
  private limits = new Map<string, TokenLimit>();
  private windows = new Map<string, Entry[]>();
  constructor(
    private rpmFor: (provider: string) => number | undefined,
    private now: () => number = Date.now,
    private sleep: (ms: number) => Promise<void> = realSleep,
  ) {}

  setTokenLimit(provider: string, model: string, limit: TokenLimit): void { this.limits.set(`${provider}|${model}`, limit); }

  async acquire(provider: string, opts?: AcquireOpts): Promise<Reservation> {
    const t = this.now();
    const blocked = Math.max(this.blockedUntil.get(`${provider}|`) ?? 0, opts ? (this.blockedUntil.get(`${provider}|${opts.model}`) ?? 0) : 0);
    const start = Math.max(t, this.nextAt.get(provider) ?? 0, blocked);
    if (opts?.maxWaitMs !== undefined && start - t > opts.maxWaitMs) throw new RateWaitError(start - t);
    const rpm = this.rpmFor(provider);
    this.nextAt.set(provider, start + (rpm ? 60000 / rpm : 0));
    if (start > t) await this.sleep(start - t);
    if (!opts) return NOOP;

    const key = `${provider}|${opts.model}`;
    const limit = this.limits.get(key) ?? {};
    const capT = limit.tpm ? Math.floor(limit.tpm * BUDGET) : Infinity;
    const capI = limit.itpm ? Math.floor(limit.itpm * BUDGET) : Infinity;
    // A request bigger than the whole budget is capped so it can go through on an empty window instead of waiting forever.
    const needI = Math.min(opts.inputTokens, capI);
    const needT = Math.min(opts.inputTokens + opts.outputTokens, capT);
    for (;;) {
      const now = this.now();
      const win = (this.windows.get(key) ?? []).filter((e) => now - e.t < WINDOW_MS);
      this.windows.set(key, win);
      let usedT = win.reduce((n, e) => n + e.total, 0), usedI = win.reduce((n, e) => n + e.input, 0);
      if (usedT + needT <= capT && usedI + needI <= capI) break;
      let wait = WINDOW_MS;
      for (const e of win) { // entries are in time order: find when enough of them have expired
        usedT -= e.total; usedI -= e.input;
        if (usedT + needT <= capT && usedI + needI <= capI) { wait = e.t + WINDOW_MS - now; break; }
      }
      wait = Math.max(50, wait);
      if (opts.maxWaitMs !== undefined && wait > opts.maxWaitMs) throw new RateWaitError(wait);
      opts.onWait?.(wait);
      await this.sleep(wait);
    }
    const entry: Entry = { t: this.now(), input: opts.inputTokens, total: opts.inputTokens + opts.outputTokens };
    this.windows.get(key)!.push(entry);
    return {
      settle: (u) => { entry.input = u.inputTokens; entry.total = u.inputTokens + u.outputTokens; },
      release: () => { const w = this.windows.get(key); const i = w?.indexOf(entry) ?? -1; if (i >= 0) w!.splice(i, 1); },
    };
  }

  /** Block a whole provider, or only one model of it (providers such as Groq limit per model). */
  block(provider: string, ms: number, model?: string): void { this.blockedUntil.set(`${provider}|${model ?? ''}`, this.now() + ms); }
}
