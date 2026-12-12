import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { ResolvedModel } from '../config/types';

export interface Capabilities { toolCalling: boolean; json: boolean; probedAt: number; tpm?: number; itpm?: number }
const key = (m: Pick<ResolvedModel, 'provider' | 'model'>) => `${m.provider}:${m.model}`;

export class CapabilityStore {
  private map = new Map<string, Capabilities>();
  constructor(private file?: string) {
    if (file && existsSync(file)) {
      try { for (const [k, v] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) this.map.set(k, v as Capabilities); } catch { /* ignore corrupt cache */ }
    }
  }
  get(m: Pick<ResolvedModel, 'provider' | 'model'>): Capabilities | undefined { return this.map.get(key(m)); }
  patch(m: Pick<ResolvedModel, 'provider' | 'model'>, p: Partial<Capabilities>): void {
    this.set(m, { toolCalling: true, json: true, probedAt: 0, ...this.get(m), ...p });
  }
  set(m: Pick<ResolvedModel, 'provider' | 'model'>, c: Capabilities): void {
    this.map.set(key(m), c);
    if (this.file) writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.map), null, 2));
  }
}

/** Prompt-context budget in characters: 40% of the model context, capped. */
export const contextBudgetChars = (m: Pick<ResolvedModel, 'contextTokens'>): number => Math.min(24000, Math.floor(m.contextTokens * 4 * 0.4));
