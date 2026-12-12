import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CliClient, parseModelSpec, readServerInfo } from '../src/cli/client';

describe('parseModelSpec', () => {
  it('splits at the first colon so model ids may contain colons and slashes', () => {
    expect(parseModelSpec('groq:openai/gpt-oss-120b')).toEqual({ provider: 'groq', model: 'openai/gpt-oss-120b' });
    expect(parseModelSpec('openrouter:qwen/qwen3-coder:free')).toEqual({ provider: 'openrouter', model: 'qwen/qwen3-coder:free' });
  });
  it('rejects a spec without provider or model', () => {
    expect(() => parseModelSpec('justmodel')).toThrow(/provider:model/);
    expect(() => parseModelSpec('groq:')).toThrow(/provider:model/);
  });
});

describe('readServerInfo', () => {
  it('reads server.json', () => {
    const d = mkdtempSync(join(tmpdir(), 'cli-'));
    writeFileSync(join(d, 'server.json'), JSON.stringify({ port: 4317, token: 't' }));
    expect(readServerInfo(d)).toEqual({ port: 4317, token: 't' });
  });
  it('explains what to do when the server has not been started', () => {
    expect(() => readServerInfo(mkdtempSync(join(tmpdir(), 'cli-')))).toThrow(/factory serve/);
  });
});

describe('CliClient', () => {
  it('sends the token and parses JSON; surfaces API errors with their message', async () => {
    const calls: any[] = [];
    const fetchFn = (async (url: string, init: any) => {
      calls.push([url, init]);
      return url.endsWith('/bad') ? { ok: false, status: 400, text: async () => JSON.stringify({ error: 'nope' }) } : { ok: true, status: 200, text: async () => JSON.stringify({ a: 1 }) };
    }) as any;
    const c = new CliClient({ port: 4317, token: 'tok' }, fetchFn);
    expect(await c.request('GET', '/api/runs')).toEqual({ a: 1 });
    expect(calls[0][0]).toBe('http://127.0.0.1:4317/api/runs');
    expect(calls[0][1].headers['x-factory-token']).toBe('tok');
    await expect(c.request('POST', '/api/bad', {})).rejects.toThrow('nope');
  });
  it('explains a refused connection', async () => {
    const c = new CliClient({ port: 1, token: 't' }, (async () => { throw new Error('ECONNREFUSED'); }) as any);
    await expect(c.request('GET', '/api/runs')).rejects.toThrow(/factory serve/);
  });
});
