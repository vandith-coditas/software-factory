import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { ZodType, ZodTypeDef } from 'zod';
import type { ResolvedModel } from '../config/types';
import { schemaInstruction } from './aiBackend';
import { LlmError, SchemaError, type ChatMessage, type ModelBackend, type ToolDef, type Usage } from './types';

/**
 * TEMPORARY backend: runs the local `claude` CLI headless, so the factory can use the user's Claude plan
 * (login or CLAUDE_CODE_OAUTH_TOKEN) instead of an API key. See docs/superpowers/plans/2026-12-11-claude-cli-backend-temporary.md.
 */
export interface CliRun { code: number | null; stdout: string; stderr: string; timedOut: boolean }
export type CliSpawn = (args: string[], o: { cwd?: string; input: string; env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<CliRun>;

/** On Windows the npm shim is a .cmd that Node cannot spawn without a shell; use the native binary beside it. */
function claudeBinary(): string {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  if (process.platform === 'win32' && process.env.APPDATA) {
    const exe = join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    if (existsSync(exe)) return exe;
  }
  return 'claude';
}

const realSpawn: CliSpawn = (args, o) => new Promise((resolve, reject) => {
  const child = spawn(claudeBinary(), args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '', stderr = '', timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, o.timeoutMs);
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('error', (e) => { clearTimeout(timer); reject(new LlmError(`could not start the claude CLI: ${e.message}. Install Claude Code or set CLAUDE_BIN.`, 500)); });
  child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
  child.stdin.end(o.input);
});

const BASE_ARGS = ['-p', '--output-format', 'json', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'];
const AGENT_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(npm:*)', 'Bash(node:*)', 'Bash(npx:*)', 'Bash(git status:*)', 'Bash(git diff:*)'];

function parse(run: CliRun): { text: string; usage: Usage; turns: number } {
  if (run.timedOut) throw new LlmError('claude CLI timed out', 504);
  let j: any;
  try { j = JSON.parse(run.stdout); } catch { j = undefined; }
  if (!j) throw new LlmError(`claude CLI failed (exit ${run.code}): ${(run.stderr || run.stdout).trim().slice(0, 300)}`, run.code === 0 ? undefined : 500);
  const text = String(j.result ?? '');
  if (j.is_error || run.code) {
    const limited = j.api_error_status === 429 || /usage limit|rate limit|limit reached/i.test(text);
    throw new LlmError(`claude CLI error: ${text.slice(0, 300) || run.stderr.trim().slice(0, 300)}`, limited ? 429 : (typeof j.api_error_status === 'number' ? j.api_error_status : 500));
  }
  const u = j.usage ?? {};
  // Cache reads are the CLI's own base prompt (about 50k tokens, nearly all cached); counting them would trip per-task token budgets on every attempt.
  return { text, usage: { inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), outputTokens: u.output_tokens ?? 0 }, turns: Number(j.num_turns ?? 1) };
}

function extractJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(t); } catch { /* fall through to the outermost braces */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch { /* not JSON */ } }
  throw new SchemaError(`claude CLI did not return JSON: ${t.slice(0, 120)}`);
}

export class ClaudeCliBackend implements ModelBackend {
  constructor(private run: CliSpawn = realSpawn, private timeoutMs = 600000) {}

  private env(m: ResolvedModel): NodeJS.ProcessEnv {
    return m.apiKey ? { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: m.apiKey } : { ...process.env };
  }

  async complete(m: ResolvedModel, req: { system: string; messages: ChatMessage[]; maxOutputTokens?: number }) {
    const input = req.messages.map((x) => `${x.role === 'assistant' ? 'Assistant' : 'User'}: ${x.content}`).join('\n\n');
    const r = parse(await this.run([...BASE_ARGS, '--model', m.model, '--tools', '', '--append-system-prompt', req.system], { input, env: this.env(m), timeoutMs: this.timeoutMs }));
    return { text: r.text, usage: r.usage };
  }

  async generateObject<T>(m: ResolvedModel, req: { system: string; prompt: string; schema: ZodType<T, ZodTypeDef, any> }) {
    const r = parse(await this.run([...BASE_ARGS, '--model', m.model, '--tools', '', '--append-system-prompt', schemaInstruction(req.system, req.schema)], { input: req.prompt, env: this.env(m), timeoutMs: this.timeoutMs }));
    const parsed = req.schema.safeParse(extractJson(r.text));
    if (!parsed.success) throw new SchemaError(`invalid output: ${parsed.error.message}`);
    return { data: parsed.data, usage: r.usage };
  }

  async runAgent(m: ResolvedModel, req: { system: string; prompt: string; tools: ToolDef[]; maxSteps: number; cwd?: string }) {
    if (!req.cwd) throw new LlmError('claude CLI agent needs a working directory (cwd)', 500);
    const args = [...BASE_ARGS, '--model', m.model, '--permission-mode', 'acceptEdits', '--allowedTools', ...AGENT_TOOLS, '--append-system-prompt', req.system];
    let cwd = req.cwd;
    try { cwd = realpathSync.native(req.cwd); } catch { /* keep the given path */ } // Claude Code refuses to write through Windows 8.3 short names such as VANDIT~1
    const r = parse(await this.run(args, { cwd, input: req.prompt, env: this.env(m), timeoutMs: this.timeoutMs }));
    return { text: r.text, usage: r.usage, steps: r.turns };
  }

  async listModels(): Promise<string[]> { return ['haiku', 'sonnet', 'opus']; }
}
