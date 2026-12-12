import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGates } from '../src/packs';
import { designDetectorGate, findDetector } from '../src/packs/standards';
import { Knowledge } from '../src/knowledge/knowledge';
import type { Conventions } from '../src/schemas';

let root: string;
const saved = process.env.FACTORY_IMPECCABLE;
const put = (p: string, c: string) => { const f = join(root, p); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, c); };
const conv = (packs: string[] = ['standards']): Conventions => ({ stack: [], packageManager: 'npm', commands: {}, standardsDocs: [], standardsSummary: '', testLayout: '', packs, notes: [] });
const ctx = (changed: string[]) => ({ workdir: root, changed, conventions: conv(), timeoutSec: 20 });
/** A stand-in detector: records its arguments and prints the findings given. */
const fakeDetector = (findings: object[]) => {
  put('fake.mjs', `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(join(root, 'args.txt'))}, process.argv.slice(2).join(' ')); console.log(${JSON.stringify(JSON.stringify(findings))});`);
  process.env.FACTORY_IMPECCABLE = `node "${join(root, 'fake.mjs')}"`;
};
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'design-')); });
afterEach(() => { if (saved === undefined) delete process.env.FACTORY_IMPECCABLE; else process.env.FACTORY_IMPECCABLE = saved; });

describe('design-detector gate', () => {
  it('lists findings with file, line and rule, and is advisory not blocking', async () => {
    put('src/A.tsx', 'x'); fakeDetector([{ antipattern: 'gradient-text', name: 'Gradient text', severity: 'warning', file: join(root, 'src/A.tsx'), line: 7, snippet: 'x' }]);
    const r = await designDetectorGate.run(ctx(['src/A.tsx']));
    expect(r.passed).toBe(false); expect(r.blocking).toBe(false); expect(r.verified).toBe(true);
    expect(r.detail).toContain('src/A.tsx:7'); expect(r.detail).toContain('Gradient text');
  });
  it('passes when the detector finds nothing, and only scans changed UI files', async () => {
    put('src/A.tsx', 'x'); put('README.md', 'x'); fakeDetector([]);
    const r = await designDetectorGate.run(ctx(['src/A.tsx', 'README.md', 'src/util.ts']));
    expect(r.passed).toBe(true);
    const args = readFileSync(join(root, 'args.txt'), 'utf8');
    expect(args).toContain('detect --json'); expect(args).toContain('A.tsx'); expect(args).not.toContain('README'); expect(args).not.toContain('util.ts');
  });
  it('does nothing when no UI file changed', async () => {
    fakeDetector([{ name: 'should not run' }]);
    const r = await designDetectorGate.run(ctx(['src/util.ts']));
    expect(r.passed).toBe(true); expect(r.detail).toContain('No UI files');
  });
  it('finds no detector when none is installed', () => {
    expect(findDetector({}, join(root, 'nohome'))).toBeUndefined();
    expect(findDetector({ FACTORY_IMPECCABLE: 'x' }, join(root, 'nohome'))).toBe('x');
  });
  it('is part of the standards pack and can be disabled', () => {
    expect(buildGates(conv(), []).map((g) => g.name)).toContain('design-detector');
    expect(buildGates(conv(), ['design-detector']).map((g) => g.name)).not.toContain('design-detector');
    expect(buildGates(conv([]), []).map((g) => g.name)).not.toContain('design-detector');
  });
});

describe('design rules in the pack', () => {
  it('are served to the builder alongside the Sunset rules', () => {
    const k = new Knowledge(root, join(process.cwd(), 'src/packs'));
    expect(k.slice('make the layout responsive on a phone', 1500, ['standards']).toLowerCase()).toContain('390');
    expect(k.slice('show empty and loading states for the list', 1500, ['standards']).toLowerCase()).toContain('empty');
  });
});
