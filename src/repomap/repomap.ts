import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next', '.factory-state']);
const SRC = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const EXPORT = /export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class|interface|type|enum)\s+([A-Za-z0-9_$]+)/g;

export function buildRepoMap(root: string, opts: { maxChars?: number; depth?: number } = {}): string {
  const maxChars = opts.maxChars ?? 6000, depth = opts.depth ?? 4;
  const lines: string[] = [];
  const visit = (dir: string, d: number) => {
    if (d > depth) return;
    for (const name of readdirSync(dir).sort()) {
      if (SKIP.has(name)) continue;
      const p = join(dir, name);
      const rel = relative(root, p).replace(/\\/g, '/');
      if (statSync(p).isDirectory()) { visit(p, d + 1); continue; }
      let line = rel;
      if (SRC.test(name) && statSync(p).size < 200_000) {
        const names = [...readFileSync(p, 'utf8').matchAll(EXPORT)].map((m) => m[1]).slice(0, 6);
        if (names.length) line += `  [${names.join(', ')}]`;
      }
      lines.push(line);
    }
  };
  visit(root, 0);
  const text = lines.join('\n');
  return text.length <= maxChars ? text : `${text.slice(0, maxChars)}\n...[map truncated]`;
}
