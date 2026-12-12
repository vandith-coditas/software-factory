import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { BRAND, hasBrand, scanHistory, scanTree } from '../scripts/check-brand';

const word = ['Cod', 'itas'].join('');
const repo = (files: Record<string, string>, publicignore = '') => {
  const d = mkdtempSync(join(tmpdir(), 'nb-'));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', ...a], { cwd: d, encoding: 'utf8' });
  g('init', '-q');
  for (const [p, t] of Object.entries(files)) { mkdirSync(join(d, p, '..'), { recursive: true }); writeFileSync(join(d, p), t); }
  if (publicignore) writeFileSync(join(d, '.publicignore'), publicignore);
  g('add', '-A'); g('commit', '-q', '-m', 'init');
  return { d, g };
};

describe('the public tree carries no brand string', () => {
  it('allows the Sunset package scope and the maintainers\' email domain, nothing else', () => {
    const w = word.toLowerCase();
    expect(hasBrand(`import x from '@${w}-ai/sunset-ui'`)).toBe(false);
    expect(hasBrand(`someone@${w}.com`)).toBe(false);
    expect(hasBrand(`the ${word} team`)).toBe(true);
    expect(hasBrand(`${w}-ai/other`)).toBe(true);
  });
  it('the real repository is clean (everything outside .publicignore)', () => {
    expect(scanTree(process.cwd())).toEqual([]);
  });
  it('matches every case form, including the package scope', () => {
    for (const s of [word, word.toUpperCase(), word.toLowerCase(), `@${word.toLowerCase()}-ai/x`]) expect(BRAND.test(s)).toBe(true);
    expect(BRAND.test('a normal sentence')).toBe(false);
  });
  it('finds the string in file text and in a file name, with the line', () => {
    const { d } = repo({ 'src/a.ts': `const x = 1;\n// by ${word}\n`, [`docs/${word.toLowerCase()}.md`]: 'x' });
    const hits = scanTree(d);
    expect(hits.find((h) => h.where === 'src/a.ts')?.line).toBe(2);
    expect(hits.some((h) => h.text === 'file name')).toBe(true);
  });
  it('skips paths listed in .publicignore', () => {
    const { d } = repo({ 'ui/app.tsx': word, 'src/ok.ts': 'fine' }, 'ui/\n');
    expect(scanTree(d)).toEqual([]);
  });
  it('the history scan flags an author email, a message, and a change in a published path', () => {
    const { d, g } = repo({ 'a.txt': 'clean' });
    writeFileSync(join(d, 'a.txt'), `by ${word}`); g('add', '-A'); g('-c', `user.email=me@${word.toLowerCase()}.com`, 'commit', '-q', '-m', `fix for ${word}`);
    const where = scanHistory(d).map((h) => h.where).join(' ');
    expect(where).toMatch(/commit /); expect(where).toMatch(/:a\.txt/);
  });
});
