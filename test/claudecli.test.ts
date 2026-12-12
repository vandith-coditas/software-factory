import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ConfigService } from '../src/config/service';
import { ClaudeCliBackend, type CliRun, type CliSpawn } from '../src/llm/claudeCli';
import { RoutingBackend } from '../src/llm/routing';
import { FakeBackend } from '../src/llm/fake';
import { LlmError, SchemaError } from '../src/llm/types';

const m = { role: 'builder', provider: 'claude', model: 'haiku', baseUrl: 'claude-cli://local', contextTokens: 32000, kind: 'claude-cli' } as any;
const ok = (result: string, extra: object = {}): CliRun => ({ code: 0, timedOut: false, stderr: '', stdout: JSON.stringify({ type: 'result', is_error: false, result, num_turns: 3, usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 40000, output_tokens: 20 }, ...extra }) });
function fakeCli(run: CliRun | ((args: string[]) => CliRun)) {
  const seen: { args: string[]; cwd?: string; input: string; env: NodeJS.ProcessEnv }[] = [];
  const spawn: CliSpawn = async (args, o) => { seen.push({ args, cwd: o.cwd, input: o.input, env: o.env }); return typeof run === 'function' ? run(args) : run; };
  return { backend: new ClaudeCliBackend(spawn), seen };
}

describe('ClaudeCliBackend', () => {
  it('complete returns the result text and counts new tokens, not cache reads', async () => {
    const { backend, seen } = fakeCli(ok('hello'));
    const r = await backend.complete(m, { system: 'sys', messages: [{ role: 'user', content: 'hi' }] });
    expect(r.text).toBe('hello');
    expect(r.usage).toEqual({ inputTokens: 105, outputTokens: 20 });
    expect(seen[0].args).toEqual(expect.arrayContaining(['-p', '--output-format', 'json', '--model', 'haiku']));
    expect(seen[0].input).toContain('hi');
  });
  it('generateObject parses fenced JSON and validates it against the schema', async () => {
    const { backend } = fakeCli(ok('```json\n{"ok":true}\n```'));
    const r = await backend.generateObject(m, { system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }) });
    expect(r.data).toEqual({ ok: true });
  });
  it('generateObject reports schema violations as SchemaError so the router can repair', async () => {
    const { backend } = fakeCli(ok('{"ok":"yes"}'));
    await expect(backend.generateObject(m, { system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }) })).rejects.toBeInstanceOf(SchemaError);
    const { backend: b2 } = fakeCli(ok('not json at all'));
    await expect(b2.generateObject(m, { system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }) })).rejects.toBeInstanceOf(SchemaError);
  });
  it('runAgent runs in the target repo with edit tools, a limited Bash, the system prompt, and the prompt on stdin', async () => {
    const { backend, seen } = fakeCli(ok('DONE: added multiply'));
    const r = await backend.runAgent(m, { system: 'BE CAREFUL', prompt: 'TASK t1: add multiply', tools: [], maxSteps: 12, cwd: 'C:/work/repo' });
    expect(r).toMatchObject({ text: 'DONE: added multiply', steps: 3 });
    const s = seen[0];
    expect(s.cwd).toBe('C:/work/repo');
    expect(s.input).toContain('TASK t1: add multiply');
    expect(s.args).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits', '--allowedTools', 'Edit', 'Write', 'Read']));
    expect(s.args.join(' ')).toContain('BE CAREFUL');
    expect(s.args).not.toContain('Bash'); // never unrestricted Bash
    expect(s.args.some((a) => a.startsWith('Bash('))).toBe(true);
  });
  it('runAgent refuses to run without a working directory', async () => {
    const { backend } = fakeCli(ok('x'));
    await expect(backend.runAgent(m, { system: 's', prompt: 'p', tools: [], maxSteps: 3 })).rejects.toThrow(/working directory/);
  });
  it('passes the token through the environment only, never in args or stdin', async () => {
    const { backend, seen } = fakeCli(ok('hi'));
    await backend.complete({ ...m, apiKey: 'sk-ant-oat-SECRET' }, { system: 's', messages: [{ role: 'user', content: 'x' }] });
    expect(seen[0].env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat-SECRET');
    expect(JSON.stringify(seen[0].args)).not.toContain('SECRET');
    expect(seen[0].input).not.toContain('SECRET');
  });
  it('maps a plan usage limit to a 429 LlmError so the router waits or fails over', async () => {
    const { backend } = fakeCli(ok('Claude usage limit reached. Your limit will reset at 5pm.', { is_error: true }));
    await expect(backend.complete(m, { system: 's', messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({ status: 429 });
  });
  it('maps a failed process to an LlmError carrying stderr', async () => {
    const { backend } = fakeCli({ code: 1, timedOut: false, stdout: '', stderr: 'not logged in' });
    await expect(backend.complete(m, { system: 's', messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow(/not logged in/);
  });
  it('maps a timeout to a retryable LlmError', async () => {
    const { backend } = fakeCli({ code: null, timedOut: true, stdout: '', stderr: '' });
    const e = await backend.complete(m, { system: 's', messages: [{ role: 'user', content: 'x' }] }).catch((x) => x);
    expect(e).toBeInstanceOf(LlmError);
    expect(e.status).toBe(504);
  });
});

describe('RoutingBackend', () => {
  it('sends claude-cli models to the CLI backend and everything else to the default', async () => {
    const cli = new FakeBackend(); const std = new FakeBackend();
    cli.queueObject({ ok: true }); std.queueObject({ ok: true });
    const r = new RoutingBackend({ 'claude-cli': cli }, std);
    const schema = z.object({ ok: z.boolean() });
    await r.generateObject(m, { system: 's', prompt: 'p', schema });
    await r.generateObject({ ...m, kind: 'openai', provider: 'groq', model: 'x' }, { system: 's', prompt: 'p', schema });
    expect(cli.calls).toHaveLength(1);
    expect(std.calls).toHaveLength(1);
  });
  it('lists the CLI model aliases for a claude-cli provider', async () => {
    const r = new RoutingBackend({}, new FakeBackend());
    expect(await r.listModels!({ baseUrl: 'claude-cli://local' })).toEqual(expect.arrayContaining(['haiku', 'sonnet']));
  });
});

describe('provider kind in config', () => {
  it('is carried into the resolved model', () => {
    const c = new ConfigService({ dir: mkdtempSync(join(tmpdir(), 'ck-')), env: {} });
    c.patch({ providers: { claude: { baseUrl: 'claude-cli://local', kind: 'claude-cli' } } });
    expect(c.resolveModel('claude', 'haiku', 'builder').kind).toBe('claude-cli');
    expect(c.resolveModel('groq', 'x', 'builder').kind).toBe('openai');
  });
});

describe('provider kind inference', () => {
  it('treats a claude-cli:// address as the CLI backend even when no kind was saved', () => {
    const c = new ConfigService({ dir: mkdtempSync(join(tmpdir(), 'ck2-')), env: {} });
    c.patch({ providers: { claude: { baseUrl: 'claude-cli://local' } } });
    expect(c.resolveModel('claude', 'haiku', 'builder').kind).toBe('claude-cli');
  });
});

describe('ClaudeCliBackend working directory', () => {
  it('expands Windows 8.3 short names (Claude Code refuses to write through them) by resolving the real path', async () => {
    const { realpathSync } = await import('node:fs');
    const dir = mkdtempSync(join(tmpdir(), 'ck3-'));
    const { backend, seen } = fakeCli(ok('DONE'));
    await backend.runAgent(m, { system: 's', prompt: 'p', tools: [], maxSteps: 3, cwd: dir });
    expect(seen[0].cwd).toBe(realpathSync.native(dir));
  });
});
