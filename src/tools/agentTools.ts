import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { z } from 'zod';
import type { ToolDef } from '../llm/types';
import { trimOutput } from '../util/text';
import { scrub } from '../util/scrub';
import { isCommandAllowed, resolveInside, runCommand } from './sandbox';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next']);

function walk(dir: string, out: string[] = [], max = 2000): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || out.length >= max) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out, max); else out.push(p);
  }
  return out;
}

export function createTools(root: string, opts: { extraAllowed?: string[]; timeoutSec?: number; env?: Record<string, string> }): ToolDef[] {
  const safe = (fn: (a: any) => Promise<string> | string) => async (a: any): Promise<string> => {
    try { return await fn(a); } catch (e) { return `error: ${(e as Error).message}`; }
  };
  return [
    { name: 'read_file', description: 'Read a file, optionally lines start..end (1-based, inclusive).',
      schema: z.object({ path: z.string(), start: z.number().optional(), end: z.number().optional() }),
      execute: safe(({ path, start, end }) => {
        const lines = readFileSync(resolveInside(root, path), 'utf8').split('\n');
        const s = Math.max(1, start ?? 1), e = Math.min(lines.length, end ?? lines.length);
        return trimOutput(lines.slice(s - 1, e).map((l, i) => `${s + i}: ${l}`).join('\n'), 12000);
      }) },
    { name: 'list_dir', description: 'List entries of a directory.', schema: z.object({ path: z.string() }),
      execute: safe(({ path }) => readdirSync(resolveInside(root, path)).filter((n) => !SKIP.has(n)).map((n) => (statSync(join(resolveInside(root, path), n)).isDirectory() ? `${n}/` : n)).join('\n')) },
    { name: 'grep', description: 'Search files for a regex. Returns file:line: text.', schema: z.object({ pattern: z.string(), path: z.string().default('.') }),
      execute: safe(({ pattern, path }) => {
        const re = new RegExp(pattern); const base = resolveInside(root, path ?? '.'); const hits: string[] = [];
        const files = statSync(base).isDirectory() ? walk(base) : [base];
        for (const f of files) {
          if (statSync(f).size > 300_000) continue;
          readFileSync(f, 'utf8').split('\n').forEach((l, i) => { if (hits.length < 60 && re.test(l)) hits.push(`${relative(root, f).replace(/\\/g, '/')}:${i + 1}: ${l.trim().slice(0, 160)}`); });
        }
        return hits.length ? hits.join('\n') : 'no matches';
      }) },
    { name: 'edit_file', description: 'Replace exactly one occurrence of `old` with `new` in a file. Prefer small, unique `old` snippets.',
      schema: z.object({ path: z.string(), old: z.string(), new: z.string() }),
      execute: safe(({ path, old, new: next }) => {
        const p = resolveInside(root, path); const text = readFileSync(p, 'utf8');
        const n = text.split(old).length - 1;
        if (n === 0) return 'error: old text not found; read the file and copy it exactly';
        if (n > 1) return `error: old text matches ${n} places; include more surrounding context`;
        writeFileSync(p, text.replace(old, () => next));
        return `edited ${path}`;
      }) },
    { name: 'write_file', description: 'Create or overwrite a file with full content.', schema: z.object({ path: z.string(), content: z.string() }),
      execute: safe(({ path, content }) => { const p = resolveInside(root, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content); return `wrote ${path} (${content.length} chars)`; }) },
    { name: 'run_command', description: 'Run an allowed shell command (npm, npx, node, tsc, vitest, jest, git status/diff/add/commit) in the project.', schema: z.object({ command: z.string() }),
      execute: safe(async ({ command }) => {
        const v = isCommandAllowed(command, opts.extraAllowed);
        if (!v.ok) return `error: command not allowed: ${v.reason}`;
        const r = await runCommand(root, command, opts.timeoutSec ?? 120, 3000, opts.env);
        return scrub(`exit ${r.exitCode}${r.timedOut ? ' (timed out)' : ''}\n${r.output}`);
      }) },
  ];
}
