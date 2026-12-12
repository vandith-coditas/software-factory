import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Built from parts so this file never contains the word it looks for. */
export const BRAND = new RegExp(['cod', 'itas'].join(''), 'i');

/** Allowed on purpose: the Sunset UI package scope (a dependency of ui/) and the maintainers' own email domain. */
const b = ['cod', 'itas'].join('');
const ALLOWED = new RegExp(`@${b}-ai(?=[/:\\s'"]|$)|@${b}\\.com`, 'gi');
export const hasBrand = (text: string): boolean => BRAND.test(text.replace(ALLOWED, ''));

export interface Hit { where: string; line?: number; text: string }

export function publicIgnore(root: string): string[] {
  const f = join(root, '.publicignore');
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}
const ignored = (path: string, rules: string[]) => rules.some((r) => (r.endsWith('/') ? path.startsWith(r) : path === r));
const git = (root: string, args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });

/** Every tracked or not-yet-ignored file that will be published, checked for the brand in its path and its text. */
export function scanTree(root: string): Hit[] {
  const rules = publicIgnore(root);
  const hits: Hit[] = [];
  const files = git(root, ['ls-files', '-co', '--exclude-standard']).split('\n').filter(Boolean);
  for (const f of new Set(files)) {
    if (ignored(f, rules) || !existsSync(join(root, f))) continue;
    if (hasBrand(f)) hits.push({ where: f, text: 'file name' });
    let text: string;
    try { text = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    if (text.includes('\0')) continue;
    text.split('\n').forEach((l, i) => { if (hasBrand(l)) hits.push({ where: f, line: i + 1, text: l.trim().slice(0, 120) }); });
  }
  return hits;
}

/** Commit authors, committers and messages, and any change that adds or removes the brand in a published path. Run before pushing a rewritten history. */
export function scanHistory(root: string): Hit[] {
  const rules = publicIgnore(root);
  const hits: Hit[] = [];
  const meta = git(root, ['log', '--all', '--format=%h%x09%B%x1e']).split('\x1e');
  for (const m of meta) if (hasBrand(m)) hits.push({ where: `commit ${m.trim().split('\t')[0]}`, text: m.trim().replace(/\s+/g, ' ').slice(0, 120) });
  const log = git(root, ['log', '--all', '-i', `-G${BRAND.source}`, '--name-only', '--format=commit %h']).split('\n');
  let cur = '';
  for (const l of log) { if (l.startsWith('commit ')) cur = l.slice(7); else if (l.trim() && !ignored(l.trim(), rules)) hits.push({ where: `${cur}:${l.trim()}`, text: 'history changes the brand in this path' }); }
  return hits;
}

if (process.argv[1] && /check-brand\.ts$/.test(process.argv[1])) {
  const root = process.cwd();
  const hits = [...scanTree(root), ...(process.argv.includes('--history') ? scanHistory(root) : [])];
  for (const h of hits.slice(0, 50)) console.log(`${h.where}${h.line ? `:${h.line}` : ''}  ${h.text}`);
  console.log(hits.length ? `FAIL: ${hits.length} brand hit(s)` : 'OK: no brand string in the public tree');
  process.exitCode = hits.length ? 1 : 0;
}
