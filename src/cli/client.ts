import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ServerInfo { port: number; token: string }

export function readServerInfo(stateDir: string): ServerInfo {
  const f = join(stateDir, 'server.json');
  if (!existsSync(f)) throw new Error(`No running factory found (missing ${f}). Start it with "factory serve" (npm run factory -- serve)`);
  return JSON.parse(readFileSync(f, 'utf8'));
}

export function parseModelSpec(spec: string): { provider: string; model: string } {
  const i = spec.indexOf(':');
  if (i <= 0 || i === spec.length - 1) throw new Error('Expected provider:model, for example groq:openai/gpt-oss-120b');
  return { provider: spec.slice(0, i), model: spec.slice(i + 1) };
}

export class CliClient {
  constructor(private info: ServerInfo, private fetchFn: typeof fetch = fetch) {}
  async request<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`http://127.0.0.1:${this.info.port}${path}`, { method, headers: { 'content-type': 'application/json', 'x-factory-token': this.info.token }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch { throw new Error('Cannot reach the factory server. Is it running? Start it with "factory serve" (npm run factory -- serve).'); }
    const text = await res.text();
    const data = text ? JSON.parse(text) : undefined;
    if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
    return data as T;
  }
}
