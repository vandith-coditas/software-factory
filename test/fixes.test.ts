import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { isCommandAllowed, runCommand } from '../src/tools/sandbox';
import { ArtifactStore } from '../src/store/artifacts';
import { Store } from '../src/store/store';
import { EventBus, Meter, scrub } from '../src/events/bus';
import { registerSecret } from '../src/util/scrub';
import { Reporter } from '../src/reporter/reporter';
import { ConfigService } from '../src/config/service';
import { RateLimiter } from '../src/llm/limiter';
import { FakeBackend } from '../src/llm/fake';
import { CapabilityStore } from '../src/llm/caps';
import { Router } from '../src/llm/router';
import { LlmError } from '../src/llm/types';
import { cloneRepo, git } from '../src/tools/git';

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

describe('C2 command policy', () => {
  it('rejects shell metacharacter and arbitrary-code bypasses', () => {
    for (const c of ['npm test\nrm -rf ..', 'npm test & del /f /q ..\\x', 'npm test `rm -rf ..`', 'npm test $(rm -rf ..)', 'npm test > ../../out.txt',
      'git log --output=../../pwn.txt', 'git diff --no-index ../../secret x', 'node -e "require(\'fs\').rmSync(\'..\')"', 'npx some-pkg', 'npm install evil-pkg', 'npm exec foo', 'npm config set registry http://evil']) {
      expect(isCommandAllowed(c).ok, c).toBe(false);
    }
  });
  it('still allows normal commands, including words like curl inside arguments', () => {
    for (const c of ['npm test', 'npm test -- --grep curl', 'npx tsc --noEmit', 'npm run lint && npm test', 'npm ci', 'node --test', 'git status']) {
      expect(isCommandAllowed(c).ok, c).toBe(true);
    }
  });
});

describe('I1 secrets', () => {
  it('child processes do not inherit API keys', async () => {
    process.env.GROQ_API_KEY = 'super-secret-env-value';
    try {
      const r = await runCommand(tmp('env-'), 'node -p "String(process.env.GROQ_API_KEY)"', 20);
      expect(r.full).not.toContain('super-secret-env-value');
    } finally { delete process.env.GROQ_API_KEY; }
  });
  it('artifacts are scrubbed on write, by pattern and by registered value', () => {
    const a = new ArtifactStore(tmp('art-'));
    registerSecret('custom-gateway-key-123456');
    a.write('r', 'x.json', { out: 'key gsk_abcdefghijklmnopqrstuvwx and custom-gateway-key-123456' });
    const text = readFileSync(join(a.dir('r'), 'x.json'), 'utf8');
    expect(text).not.toContain('gsk_abcdefghijkl');
    expect(text).not.toContain('custom-gateway-key-123456');
    expect(a.read('r', 'x.json', z.object({ out: z.string() })).out).toContain('key');
  });
});

describe('I2 scrub never corrupts or throws', () => {
  it('emit survives a trailing _authToken value and keeps Bearer text readable', () => {
    const dir = tmp('bus-'); const store = new Store(join(dir, 'f.db')); const run = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' });
    const bus = new EventBus(store);
    expect(() => bus.emit(run.id, 'x', { note: 'npm err //registry/:_authToken=abc123' })).not.toThrow();
    bus.emit(run.id, 'y', { h: 'Authorization: Bearer abc.def' });
    const all = JSON.stringify(store.listEvents(run.id));
    expect(all).not.toContain('abc123'); expect(all).not.toContain('abc.def'); expect(all).not.toMatch(/Authorization: \d/);
    expect(scrub('Authorization: Bearer abc')).toBe('Authorization: ***REDACTED***');
  });
});

describe('I3 reporter', () => {
  let config: ConfigService, store: Store, bus: EventBus, runId: string;
  beforeEach(() => {
    const dir = tmp('rep2-'); config = new ConfigService({ dir, env: {} }); config.patch({ reporter: { url: 'http://c/x', token: 't' } });
    store = new Store(join(dir, 'f.db')); bus = new EventBus(store); runId = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
  });
  it('concurrent sends never overlap requests and never lose the latest state', async () => {
    const bodies: any[] = []; let inflight = 0, maxInflight = 0;
    const r = new Reporter({ store, bus, config, fetchFn: (async (_u: string, i: any) => { inflight++; maxInflight = Math.max(maxInflight, inflight); await new Promise((s) => setTimeout(s, 20)); inflight--; bodies.push(JSON.parse(i.body)); return { ok: true, status: 200 }; }) as any });
    await Promise.all([r.send(runId), r.send(runId), r.send(runId)]);
    expect(maxInflight).toBe(1);
    expect(bodies.filter((b) => b.type === 'pipeline')).toHaveLength(1);
    expect(bodies.some((b) => b.type === 'heartbeat')).toBe(true);
  });
  it('an unknown run returns false instead of throwing', async () => {
    await expect(new Reporter({ store, bus, config }).send('nope')).resolves.toBe(false);
  });
});

describe('I7 429 fails over instead of waiting on the blocked provider', () => {
  it('goes to the fallback after one 429', async () => {
    const dir = tmp('r429-'); const config = new ConfigService({ dir, env: { GROQ_API_KEY: 'k', OPENROUTER_API_KEY: 'k2' } });
    config.patch({ fallback: [{ provider: 'openrouter', model: 'fb-model' }] });
    const store = new Store(join(dir, 'f.db')); const runId = store.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
    const fake = new FakeBackend(); const noSleep = async () => {};
    const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, noSleep), caps: new CapabilityStore(), sleep: noSleep });
    fake.queueObject(new LlmError('daily limit', 429, 1_800_000)); fake.queueObject({ ok: true });
    await router.for(runId).object('builder', { label: 'x', system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }) });
    expect(fake.calls.map((c) => c.model)).toEqual(['openai/gpt-oss-120b', 'fb-model']);
  });
});

describe('I8 invalid live config', () => {
  it('keeps the last good config when the local file becomes invalid', async () => {
    const { utimesSync } = await import('node:fs');
    const dir = tmp('cfg2-'); const c = new ConfigService({ dir, env: {} });
    expect(c.get().limits.maxBuildRetries).toBe(3);
    const f = join(dir, 'factory.local.json'); writeFileSync(f, '{ not json'); const fut = new Date(Date.now() + 5000); utimesSync(f, fut, fut);
    expect(c.get().limits.maxBuildRetries).toBe(3);
    expect(c.lastError).toBeTruthy();
  });
});

describe('I5/I11 clone hardening', () => {
  it('rejects option-like sources', async () => {
    await expect(cloneRepo('--upload-pack=calc', join(tmp('cl-'), 'd'))).rejects.toThrow(/invalid/i);
  });
  it('does not convert line endings even when the user has autocrlf=true', async () => {
    const src = tmp('crlf-'); await git(src, ['init', '-q']); writeFileSync(join(src, 'a.txt'), 'one\ntwo\n');
    await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'i']);
    Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'true' });
    try {
      const dest = join(tmp('crlf2-'), 'd'); await cloneRepo(src, dest);
      expect(readFileSync(join(dest, 'a.txt'), 'utf8')).toBe('one\ntwo\n');
    } finally { delete process.env.GIT_CONFIG_COUNT; delete process.env.GIT_CONFIG_KEY_0; delete process.env.GIT_CONFIG_VALUE_0; }
  });
});
void mkdirSync;
