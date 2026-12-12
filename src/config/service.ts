import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { registerSecret } from '../util/scrub';
import { ConfigSchema, DEFAULT_CONFIG, type FactoryConfig, type ResolvedModel, type Role } from './types';

export function deepMerge(base: any, over: any): any {
  if (over === undefined) return base;
  if (over === null || Array.isArray(over) || typeof over !== 'object') return over;
  const out: any = base && typeof base === 'object' && !Array.isArray(base) ? { ...base } : {};
  for (const k of Object.keys(over)) {
    if (over[k] === null && k in out && typeof out[k] === 'object') delete out[k];
    else out[k] = deepMerge(out[k], over[k]);
  }
  return out;
}

export function publicConfig(cfg: FactoryConfig): object {
  const copy = JSON.parse(JSON.stringify(cfg));
  for (const p of Object.values<any>(copy.providers)) if (p.apiKey) p.apiKey = '***';
  if (copy.reporter?.token) copy.reporter.token = '***';
  return copy;
}

const readJson = (f: string): any => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {});
const mtime = (f: string): number => { try { return statSync(f).mtimeMs; } catch { return -1; } };

export class ConfigService {
  private cfg!: FactoryConfig;
  private stamps: number[] = [];
  private listeners = new Set<(c: FactoryConfig) => void>();
  private env: NodeJS.ProcessEnv;
  private dir: string;
  lastError?: string;

  constructor(opts: { dir: string; env?: NodeJS.ProcessEnv }) {
    this.dir = opts.dir;
    this.env = opts.env ?? process.env;
    this.cfg = this.load();
  }

  private files(): string[] { return [join(this.dir, 'factory.config.json'), join(this.dir, 'factory.local.json')]; }

  private build(extra?: any): FactoryConfig {
    let raw: any = DEFAULT_CONFIG;
    for (const f of this.files()) raw = deepMerge(raw, readJson(f));
    if (extra) raw = deepMerge(raw, extra);
    return ConfigSchema.parse(raw);
  }

  private load(): FactoryConfig {
    const cfg = this.build();
    this.stamps = this.files().map(mtime);
    return cfg;
  }

  /** Where the Floor reporter sends. Settings win; FACTORY_FLOOR_URL and FACTORY_FLOOR_TOKEN fill what is unset. Kept out of get() so the token never reaches config output. */
  reporterTarget(): { url: string | null; token: string | null } {
    const r = this.get().reporter, pick = (v: string | null, k: string) => v || this.env[k]?.trim() || null;
    return { url: pick(r.url, 'FACTORY_FLOOR_URL'), token: pick(r.token, 'FACTORY_FLOOR_TOKEN') };
  }

  /** Optional live URL of the built app, shown as the Floor tile's LIVE badge. The factory itself keeps no deployment. */
  floorDeployUrl(): string | null { return this.env.FACTORY_DEPLOY_URL?.trim() || null; }

  get(): FactoryConfig {
    const now = this.files().map(mtime);
    if (now.some((v, i) => v !== this.stamps[i])) {
      try { this.cfg = this.load(); this.lastError = undefined; } catch (e) { this.lastError = (e as Error).message; this.stamps = now; return this.cfg; } // keep the last good config
      
      this.listeners.forEach((l) => l(this.cfg));
    }
    return this.cfg;
  }

  patch(partial: object): FactoryConfig {
    const local = this.files()[1];
    const merged = deepMerge(readJson(local), partial);
    this.build(merged); // validates; throws on invalid, nothing written
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(local, JSON.stringify(merged, null, 2));
    this.cfg = this.load();
    this.listeners.forEach((l) => l(this.cfg));
    return this.cfg;
  }

  onChange(cb: (c: FactoryConfig) => void): () => void { this.listeners.add(cb); return () => this.listeners.delete(cb); }

  resolveModel(provider: string, model: string, role: Role, keyEnv?: string, contextTokens?: number): ResolvedModel {
    const cfg = this.get();
    const p = cfg.providers[provider];
    if (!p) throw new Error(`Unknown provider "${provider}"`);
    const apiKey = p.apiKey ?? this.env[keyEnv ?? p.apiKeyEnv ?? ''];
    registerSecret(apiKey);
    return { role, provider, model, baseUrl: p.baseUrl, apiKey, contextTokens: contextTokens ?? 32000, kind: p.kind ?? (p.baseUrl.startsWith('claude-cli:') ? 'claude-cli' : 'openai') };
  }

  resolveRole(role: Role): ResolvedModel {
    const cfg = this.get();
    const ref = cfg.models[role] ?? cfg.models.default;
    if (!ref) throw new Error(`No model configured for role "${role}" and no default`);
    return this.resolveModel(ref.provider, ref.model, role, ref.apiKeyEnv, ref.contextTokens);
  }
}
