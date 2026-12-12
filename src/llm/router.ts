import type { ConfigService } from '../config/service';
import type { Role, ResolvedModel } from '../config/types';
import type { Meter } from '../events/bus';
import { sleep as realSleep } from '../util/text';
import type { CapabilityStore } from './caps';
import { RateWaitError, type RateLimiter, type Reservation } from './limiter';
import { estimateTokens } from './messages';
import { probeModel } from './probe';
import { parseRateLimit } from './ratelimit';
import { spanOf } from '../observability/spanOf';
import type { SpanHandle } from '../observability/types';
import type { Tracer } from '../observability/tracer';
import { assertAllowed } from './guard';
import { runTextAgent } from './textAgent';
import { LlmError, SchemaError, type AgentReq, type AgentStep, type Llm, type ModelBackend, type Pace, type Usage } from './types';

export interface RouterDeps {
  config: ConfigService; backend: ModelBackend; meter: Meter; limiter: RateLimiter; caps: CapabilityStore;
  autoProbe?: boolean;
  sleep?: (ms: number) => Promise<void>; emit?: (runId: string, type: string, data: Record<string, unknown>) => void;
  tracer?: Tracer;
}

/** Tokens reserved for a reply before its real size is known. Reasoning models spend many output tokens. */
export const OUTPUT_RESERVE = 1200;
/** Prompt wrapper the backend adds around a structured request (schema text and instructions). */
const OBJECT_OVERHEAD = 800;

/** Groq answers 400 tool_use_failed when the model emits a malformed tool call; the next sample usually works. */
const transientToolError = (e: LlmError): boolean => e.status === 400 && /tool_use_failed|failed_generation|parsing failed|failed to call a function/i.test(e.message);
const retryable = (e: unknown): boolean => !(e instanceof LlmError) || e.status === undefined || e.status === 429 || e.status >= 500 || transientToolError(e);

interface Capture { system: string; prompt: string; response?: (r: unknown) => string }
type Fn<T> = (m: ResolvedModel, hint: string | undefined, pace: Pace) => Promise<T>;

export class Router {
  private probing = new Map<string, Promise<void>>();
  constructor(private d: RouterDeps) {}

  private ensureProbed(m: ResolvedModel, runId: string): Promise<void> {
    if (!this.d.autoProbe || m.kind === 'claude-cli' || (this.d.caps.get(m)?.probedAt ?? 0) > 0) return Promise.resolve(); // the Claude CLI brings its own tools
    const k = `${m.provider}:${m.model}`;
    let p = this.probing.get(k);
    if (!p) {
      p = probeModel(this.d.backend, m).then((c) => {
        this.d.caps.patch(m, c);
        this.d.emit?.(runId, 'llm.probed', { provider: m.provider, model: m.model, toolCalling: c.toolCalling, json: c.json });
      }).catch(() => { /* a rate limit says nothing about capability: leave it unprobed and try the native loop */ })
        .finally(() => this.probing.delete(k));
      this.probing.set(k, p);
    }
    return p;
  }

  for(runId: string): Llm {
    return {
      object: (role, req) => this.call(runId, role, req.label, estimateTokens(req.system + req.prompt) + OBJECT_OVERHEAD, (m, hint) =>
        this.d.backend.generateObject(m, { system: req.system, prompt: hint ? `${req.prompt}\n\n${hint}` : req.prompt, schema: req.schema })
          .then((r) => ({ data: r.data, usage: r.usage })), { system: req.system, prompt: req.prompt, response: (r) => JSON.stringify((r as any).data) }),
      agent: (role, req) => this.call(runId, role, req.label, null, (m, _h, pace) => this.runAgent(m, req, pace, runId), { system: req.system, prompt: req.prompt, response: (r) => String((r as any).text ?? '') }),
    };
  }

  private async runAgent(m: ResolvedModel, req: AgentReq, pace: Pace, runId: string) {
    await this.ensureProbed(m, runId);
    const caps = this.d.caps.get(m);
    const keepSteps = this.d.config.get().limits.historyKeepSteps;
    const spanId = this.d.tracer?.currentSpan() ?? undefined;
    let reported = 0;
    const onStep = this.d.tracer ? (s: AgentStep) => { reported++; this.d.emit?.(runId, 'agent.thought', { spanId, index: s.index, textBlob: this.d.tracer!.blob(runId, s.text), toolNames: s.toolCalls.map((c) => c.name), label: req.label }); } : undefined;
    // Backends that return one message for the whole turn (Claude CLI, text protocol) report it once, here.
    const observe = <R extends { text: string }>(r: R): R => { if (onStep && reported === 0) onStep({ index: 0, text: r.text, toolCalls: [] }); return r; };
    const text = () => runTextAgent(async (system, messages) => {
      await pace.before(estimateTokens(system + messages.map((x) => x.content).join('')));
      try { const r = await this.d.backend.complete(m, { system, messages }); pace.after(r.usage); return r; }
      catch (e) {
        pace.abort();
        if (e instanceof LlmError && e.status === 400 && /tool choice is none|called a tool/i.test(e.message)) {
          throw new LlmError(`model requires native tool calling: ${m.provider}:${m.model} cannot use the text-protocol fallback (${e.message.slice(0, 120)})`, 400);
        }
        throw e;
      }
    }, { system: req.system, prompt: req.prompt, tools: req.tools, maxSteps: req.maxSteps });
    if (caps?.toolCalling === false) return observe(await text());
    try {
      return observe(await this.d.backend.runAgent(m, { system: req.system, prompt: req.prompt, tools: req.tools, maxSteps: req.maxSteps, pace, keepSteps, cwd: req.cwd, onStep }));
    } catch (e) {
      const verified = caps?.toolCalling === true && caps.probedAt > 0; // the probe proved native tool calling: the fallback would only hide the real error
      if (!verified && e instanceof LlmError && (e.status === 400 || e.status === 422) && /tool/i.test(e.message)) {
        // Use the text protocol for this call only. One provider 400 is not proof the model cannot call tools (it was a reasoning-echo error once), so never persist it: only the probe decides.
        return observe(await text());
      }
      throw e;
    }
  }

  private tokenLimit(m: ResolvedModel) {
    const c = this.d.caps.get(m);
    return { tpm: this.d.config.get().limits.tokensPerMinute ?? c?.tpm, itpm: c?.itpm };
  }

  private call<T extends { usage: Usage }>(runId: string, role: Role, label: string, estIn: number | null, fn: Fn<T>, cap?: Capture): Promise<T> {
    return spanOf({ runId, tracer: this.d.tracer }, 'llm', label, { role }, (h) => this.callInner(runId, role, label, estIn, fn, h, cap));
  }

  private async callInner<T extends { usage: Usage }>(runId: string, role: Role, label: string, estIn: number | null, fn: Fn<T>, h: SpanHandle, cap?: Capture): Promise<T> {
    let retries = 0; let failovers = 0;
    const cfg = this.d.config.get();
    const candidates = [this.d.config.resolveRole(role), ...cfg.fallback.map((f) => this.d.config.resolveModel(f.provider, f.model, role))];
    if (cfg.revealMode) for (const m of candidates) assertAllowed(m);
    const sleep = this.d.sleep ?? realSleep;
    let lastErr: unknown;
    for (const [ci, m] of candidates.entries()) {
      let hint: string | undefined; let repaired = false; let rateWaits = 0; let rateFailover = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        this.d.limiter.setTokenLimit(m.provider, m.model, this.tokenLimit(m));
        let held: Reservation | undefined;
        // With somewhere else to go, do not sit out a long pacing wait: fail over to the next model instead.
        const maxWaitMs = ci < candidates.length - 1 ? cfg.limits.failoverWaitMs : undefined;
        const pace: Pace = {
          before: async (est) => {
            held = await this.d.limiter.acquire(m.provider, {
              model: m.model, inputTokens: est, outputTokens: OUTPUT_RESERVE, maxWaitMs,
              onWait: (ms) => this.d.emit?.(runId, 'llm.rate_limited', { provider: m.provider, model: m.model, label, waitMs: ms, reason: 'pacing' }),
            });
          },
          after: (u) => { held?.settle(u); held = undefined; },
          abort: () => { held?.release(); held = undefined; },
        };
        const t0 = Date.now();
        try {
          if (estIn !== null) await pace.before(estIn); else await this.d.limiter.acquire(m.provider, { model: m.model, inputTokens: 0, outputTokens: 0, maxWaitMs }); // agent steps reserve per step
          const r = await fn(m, hint, pace);
          if (estIn !== null) pace.after(r.usage);
          this.d.meter.record({ runId, role, provider: m.provider, model: m.model, label, usage: r.usage, ms: Date.now() - t0 });
          h.set({ provider: m.provider, model: m.model, tokensIn: r.usage.inputTokens, tokensOut: r.usage.outputTokens, retries, failovers, systemBlob: cap ? h.blob(cap.system) : undefined, promptBlob: cap ? h.blob(cap.prompt) : undefined, responseBlob: cap?.response ? h.blob(cap.response(r)) : undefined });
          return r;
        } catch (e) {
          pace.abort();
          lastErr = e;
          if (e instanceof RateWaitError) { rateFailover = true; break; } // this model is saturated: move on rather than wait
          if (e instanceof SchemaError) {
            if (repaired) break;
            repaired = true; hint = `Your previous output was invalid (${e.message.slice(0, 300)}). Return only output that matches the required schema.`;
            continue;
          }
          if (e instanceof LlmError && e.status === 429) {
            const rl = parseRateLimit(e.message);
            if (rl?.kind === 'tpm') this.d.caps.patch(m, { tpm: rl.limit });
            if (rl?.kind === 'itpm') this.d.caps.patch(m, { itpm: rl.limit });
            this.d.limiter.block(m.provider, Math.min(120000, e.retryAfterMs ?? rl?.retryAfterMs ?? 2 ** (attempt + rateWaits) * 1000), m.model);
            rateFailover = true;
            if (ci < candidates.length - 1) break; // do not sit out the block when a fallback exists
            // No fallback: a per-minute limit clears if we wait. Waiting is not a failed attempt, so allow many waits (the limiter holds the next call until the block ends).
            if (rateWaits++ < 12) { this.d.emit?.(runId, 'llm.rate_limited', { provider: m.provider, model: m.model, label, waitMs: e.retryAfterMs ?? rl?.retryAfterMs ?? null, reason: 'provider' }); attempt--; continue; }
          }
          if (!retryable(e)) break;
          retries++;
          this.d.emit?.(runId, 'llm.retry', { provider: m.provider, model: m.model, attempt, error: (e as Error).message });
          await sleep(Math.min(30000, 1000 * 2 ** attempt));
        }
      }
      if (ci < candidates.length - 1) failovers++;
      if (ci < candidates.length - 1) this.d.emit?.(runId, 'llm.failover', { from: `${m.provider}:${m.model}`, to: `${candidates[ci + 1].provider}:${candidates[ci + 1].model}`, reason: rateFailover ? 'rate_limit' : 'error' });
    }
    const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
    throw new Error(`LLM call "${label}" failed on all models: ${lastErr instanceof SchemaError ? `output invalid: ${msg}` : msg}`);
  }
}
