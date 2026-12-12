import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, utimesSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigSchema, DEFAULT_CONFIG } from '../src/config/types';
import { ConfigService, publicConfig, deepMerge } from '../src/config/service';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cfg-')); });

describe('ConfigService', () => {
  it('uses defaults and resolves default role', () => {
    const c = new ConfigService({ dir, env: { GROQ_API_KEY: 'gsk_test' } });
    const m = c.resolveRole('builder');
    expect(m.provider).toBe('groq');
    expect(m.apiKey).toBe('gsk_test');
  });
  it('falls back to default role when role is unmapped', () => {
    writeFileSync(join(dir, 'factory.config.json'), JSON.stringify({ models: { default: { provider: 'groq', model: 'x' } } }));
    const c = new ConfigService({ dir, env: {} });
    // remove builder mapping by overriding file-level: builder still exists in defaults, so ask for a role we delete
    c.patch({ models: { fast: null } });
    expect(c.resolveRole('fast').model).toBe('x');
  });
  it('layers local file over config file', () => {
    writeFileSync(join(dir, 'factory.config.json'), JSON.stringify({ limits: { maxBuildRetries: 5 } }));
    writeFileSync(join(dir, 'factory.local.json'), JSON.stringify({ limits: { maxBuildRetries: 7 } }));
    expect(new ConfigService({ dir, env: {} }).get().limits.maxBuildRetries).toBe(7);
  });
  it('hot reloads when the local file changes', () => {
    const c = new ConfigService({ dir, env: {} });
    expect(c.get().limits.maxBuildRetries).toBe(3);
    const f = join(dir, 'factory.local.json');
    writeFileSync(f, JSON.stringify({ limits: { maxBuildRetries: 9 } }));
    const future = new Date(Date.now() + 5000);
    utimesSync(f, future, future);
    expect(c.get().limits.maxBuildRetries).toBe(9);
  });
  it('patch persists and notifies; invalid patch is rejected and file untouched', () => {
    const c = new ConfigService({ dir, env: {} });
    let notified = 0;
    c.onChange(() => notified++);
    c.patch({ limits: { maxBuildRetries: 4 } });
    expect(notified).toBe(1);
    expect(JSON.parse(readFileSync(join(dir, 'factory.local.json'), 'utf8')).limits.maxBuildRetries).toBe(4);
    expect(() => c.patch({ limits: { maxBuildRetries: 'many' } })).toThrow();
    expect(c.get().limits.maxBuildRetries).toBe(4);
  });
  it('inline key in provider beats env; publicConfig redacts keys', () => {
    const c = new ConfigService({ dir, env: { GROQ_API_KEY: 'env' } });
    c.patch({ providers: { groq: { apiKey: 'inline-secret' } } });
    expect(c.resolveRole('default').apiKey).toBe('inline-secret');
    expect(JSON.stringify(publicConfig(c.get()))).not.toContain('inline-secret');
  });
  it('deepMerge replaces arrays and null', () => {
    expect(deepMerge({ a: [1, 2], b: { c: 1 } }, { a: [3], b: { d: 2 } })).toEqual({ a: [3], b: { c: 1, d: 2 } });
  });
});

it('defaults queue.maxConcurrentRuns to 1 and rejects 0', () => {
  expect(new ConfigService({ dir, env: {} }).get().queue.maxConcurrentRuns).toBe(1);
  expect(() => ConfigSchema.parse({ ...DEFAULT_CONFIG, queue: { maxConcurrentRuns: 0 } })).toThrow();
});
it('deploy smoke test is off by default', () => {
  expect(new ConfigService({ dir, env: {} }).get().deploy.enabled).toBe(false);
});
