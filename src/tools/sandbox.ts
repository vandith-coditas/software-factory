import { execa } from 'execa';
import { spawnSync } from 'node:child_process';
import { isAbsolute, relative, resolve } from 'node:path';
import { stripAnsi, trimOutput } from '../util/text';
import { scrub } from '../util/scrub';
import { childEnv } from './env';

export function resolveInside(root: string, p: string): string {
  const abs = resolve(root, p);
  const rel = relative(root, abs);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`Path escapes workdir: ${p}`);
  return abs;
}

const DENY: RegExp[] = [
  /(^|[;&|]\s*)(rm|sudo|chmod|curl|wget|Invoke-WebRequest|iwr|format)\b/i, /\brm\s+-[a-z]*r/i, /\bgit\s+(push|remote|config|reset\s+--hard|clean)\b/i,
  /\bnpm\s+(publish|login|adduser|token|config|exec|x)\b/i, /\bnpm\s+(i|install|add)\s+[^-\s]/i, /\b(del|erase)\s+.*\/[sqf]\b/i, /\b(rd|rmdir)\s+.*\/s/i,
  /Remove-Item\s+.*-Recurse/i, /\bnode\s+(.*\s)?(-e|-p|--eval|--print)\b/i, /\bgit\b[^&|;]*(--output|--no-index|--ext-diff|--exec-path|\s-C\b)/i,
  /\|\s*(sh|bash|powershell|cmd)\b/i,
];
// Allow-list per command segment. npx only for known dev tools (never arbitrary packages).
const ALLOW = /^(npm|node|pnpm|yarn|tsc|vitest|jest|eslint|oxlint|prettier|tsx|npx\s+(--no-install\s+)?(tsc|vitest|jest|eslint|oxlint|prettier|tsx)|git\s+(status|diff|log|add|commit|show))\b/i;

// Browser tests: playwright test, and installing Chromium. Nothing broader (no --with-deps, which runs the system package manager).
const PLAYWRIGHT = /^(npx\s+(--no-install\s+)?)?playwright\s+(test(\s+[^&|;]*)?|install\s+chromium)$/i;

// Read-only exploration. They may only look inside the project: no parent-directory or absolute paths, and `find` may not act on what it finds.
const READONLY = /^(ls|cat|head|tail|wc|grep|find|pwd)(\s|$)/i;
const ESCAPES_PROJECT = /(^|[\s"'=])(\.\.([\\/]|$)|[\\/]|~|[a-z]:[\\/])/i;
const FIND_ACTIONS = /\s-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)\b/i;
const HINT = ' (use the list_dir, grep and read_file tools to explore the repo)';

/** An accident guard, not a sandbox: package scripts the agent can edit still run. Real containment needs OS-level isolation. */
export function isCommandAllowed(command: string, extraAllowed: string[] = []): { ok: boolean; reason?: string } {
  if (/[\n\r`<>]|\$\(/.test(command)) return { ok: false, reason: "newlines, backticks, redirects and substitutions are not allowed" + HINT };
  for (const re of DENY) if (re.test(command)) return { ok: false, reason: `matches blocked pattern ${re}` + HINT };
  for (const seg of command.split(/&&|\|\||;|\|/).map((x) => x.trim()).filter(Boolean)) {
    if (seg.includes("&")) return { ok: false, reason: "single & is not allowed" };
    if (READONLY.test(seg)) {
      if (ESCAPES_PROJECT.test(seg.replace(/^\S+\s*/, ''))) return { ok: false, reason: `"${seg.split(" ")[0]}" may only read inside the project: no parent-directory, absolute or home paths` + HINT };
      if (/^find\b/i.test(seg) && FIND_ACTIONS.test(seg)) return { ok: false, reason: '"find" may not run actions (-exec, -delete, -fprint...)' + HINT };
      continue;
    }
    const ok = ALLOW.test(seg) || PLAYWRIGHT.test(seg) || extraAllowed.some((a) => seg === a || seg.startsWith(a + " "));
    if (!ok) return { ok: false, reason: `"${seg.split(" ")[0]}" is not an allowed command` + HINT };
  }
  return { ok: true };
}

export interface CommandResult { ok: boolean; exitCode: number; timedOut: boolean; output: string; full: string }

/** Kill a command and everything it started. Killing only the shell leaves grandchildren (a test runner's workers) holding the output pipe, so the run never returns. */
function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch { /* already gone */ }
}

export async function runCommand(cwd: string, command: string, timeoutSec = 300, maxChars = 4000, env: Record<string, string> = {}): Promise<CommandResult> {
  const sub = execa(command, { cwd, shell: true, reject: false, all: true, env: childEnv(env), extendEnv: false, detached: process.platform !== 'win32' });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killTree(sub.pid); }, timeoutSec * 1000);
  const r = await sub.finally(() => clearTimeout(timer));
  const full = scrub(stripAnsi(String(r.all ?? '')));
  return { ok: r.exitCode === 0 && !timedOut, exitCode: r.exitCode ?? -1, timedOut, output: trimOutput(full, maxChars), full };
}
