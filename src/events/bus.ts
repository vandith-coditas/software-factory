import { appendFileSync } from 'node:fs';
import type { Store } from '../store/store';
import { scrub } from '../util/scrub';

export interface FactoryEvent { id: number; runId: string; ts: number; type: string; data: Record<string, unknown> }

export { scrub };

export class EventBus {
  private subs = new Set<(e: FactoryEvent) => void>();
  constructor(private store: Store, private jsonlPath?: string) {}
  emit(runId: string, type: string, data: Record<string, unknown> = {}): FactoryEvent {
    let safe: Record<string, unknown>;
    try { safe = JSON.parse(scrub(JSON.stringify(data))); } catch { safe = { scrubbed: scrub(String(JSON.stringify(data))).slice(0, 2000) }; }
    const ts = Date.now();
    const id = this.store.addEvent(runId, type, safe, ts);
    const ev: FactoryEvent = { id, runId, ts, type, data: safe };
    if (this.jsonlPath) appendFileSync(this.jsonlPath, JSON.stringify(ev) + '\n');
    for (const s of this.subs) { try { s(ev); } catch { /* subscriber errors never break the pipeline */ } }
    return ev;
  }
  subscribe(cb: (e: FactoryEvent) => void): () => void { this.subs.add(cb); return () => this.subs.delete(cb); }
}

export class Meter {
  constructor(private store: Store) {}
  record(m: { runId: string; role: string; provider: string; model: string; label: string; usage: { inputTokens: number; outputTokens: number }; ms: number }): void {
    this.store.addMeter({ runId: m.runId, role: m.role, provider: m.provider, model: m.model, label: m.label, inputTokens: m.usage.inputTokens, outputTokens: m.usage.outputTokens, ms: m.ms });
  }
}
