import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRepoMap } from '../src/repomap/repomap';
import { detectConventions } from '../src/stages/discover';

let root: string;
const put = (p: string, c: string) => { const f = join(root, p); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, c); };
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'disc-')); });

describe('buildRepoMap', () => {
  it('lists files with exports and skips node_modules', () => {
    put('src/a.ts', 'export function foo() {}\nexport const bar = 1;');
    put('node_modules/x/i.js', 'export const hidden = 1');
    const m = buildRepoMap(root);
    expect(m).toContain('src/a.ts');
    expect(m).toContain('foo');
    expect(m).not.toContain('hidden');
  });
  it('truncates to maxChars', () => {
    for (let i = 0; i < 80; i++) put(`src/f${i}.ts`, `export const v${i} = 1`);
    expect(buildRepoMap(root, { maxChars: 500 }).length).toBeLessThanOrEqual(560);
  });
});

describe('detectConventions', () => {
  it('reads scripts, package manager, standards docs and stack', () => {
    put('package.json', JSON.stringify({ scripts: { test: 'vitest run', lint: 'oxlint', build: 'tsc -b', dev: 'vite' }, dependencies: { react: '19' }, devDependencies: { typescript: '5', vitest: '2' } }));
    put('package-lock.json', '{}'); put('AGENTS.md', '# Rules'); put('tsconfig.json', '{}');
    const c = detectConventions(root);
    expect(c.packageManager).toBe('npm');
    expect(c.commands).toMatchObject({ test: 'npm test', lint: 'npm run lint', build: 'npm run build', typecheck: 'npx tsc --noEmit' });
    expect(c.standardsDocs).toContain('AGENTS.md');
    expect(c.stack).toEqual(expect.arrayContaining(['react', 'typescript', 'vitest']));
  });
  it('enables the standards pack from the sunset dependency or docs mentioning Potato', () => {
    put('package.json', JSON.stringify({ dependencies: { '@acme/sunset-ui': '0.14.2' } }));
    expect(detectConventions(root).packs).toContain('standards');
    const root2 = mkdtempSync(join(tmpdir(), 'disc2-'));
    writeFileSync(join(root2, 'package.json'), '{}'); writeFileSync(join(root2, 'AGENTS.md'), 'Login uses Potato.');
    expect(detectConventions(root2).packs).toContain('standards');
  });
  it('REVIEW FOCUS 4: no package.json yields no commands and a clear note', () => {
    put('README.md', 'hello');
    const c = detectConventions(root);
    expect(c.commands.test).toBeUndefined();
    expect(c.packageManager).toBe('none');
    expect(c.notes.join(' ')).toMatch(/no package\.json/i);
  });
  it('notes a missing test command', () => {
    put('package.json', JSON.stringify({ scripts: { build: 'x' } }));
    expect(detectConventions(root).notes.join(' ')).toMatch(/no test command/i);
  });
});
