import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGates, secretsGate, strayFilesGate, testsAddedGate } from '../src/packs';
import { sunsetOnlyGate, potatoAuthGate } from '../src/packs/standards';
import { Knowledge } from '../src/knowledge/knowledge';
import type { Conventions } from '../src/schemas';

let root: string;
const put = (p: string, c: string) => { const f = join(root, p); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, c); };
const conv = (packs: string[] = []): Conventions => ({ stack: [], packageManager: 'npm', commands: {}, standardsDocs: [], standardsSummary: '', testLayout: '', packs, notes: [] });
const ctx = (changed: string[]) => ({ workdir: root, changed, conventions: conv(['standards']), timeoutSec: 20 });
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'gate-')); });

describe('generic gates', () => {
  it('REVIEW FOCUS 5: blocks secrets in changed files', async () => {
    put('src/cfg.ts', 'const k = "gsk_abcdefghijklmnopqrstuvwxyz123456";');
    const r = await secretsGate.run(ctx(['src/cfg.ts']));
    expect(r.passed).toBe(false);
    expect(r.detail).toContain('src/cfg.ts');
    expect(r.detail).not.toContain('gsk_abcdefghijkl');
  });
  it('passes clean files', async () => {
    put('src/ok.ts', 'export const a = 1');
    expect((await secretsGate.run(ctx(['src/ok.ts']))).passed).toBe(true);
  });
  it('REVIEW FOCUS 5: blocks factory state and env files in the diff', async () => {
    const r = await strayFilesGate.run(ctx(['.factory-state/factory.db', '.env', 'src/a.ts']));
    expect(r.passed).toBe(false);
    expect(r.detail).toContain('.env');
  });
  it('testsAdded warns (non-blocking) when source changes without tests', async () => {
    const r = await testsAddedGate.run(ctx(['src/a.ts']));
    expect(r.passed).toBe(false);
    expect(testsAddedGate.blocking).toBe(false);
    expect((await testsAddedGate.run(ctx(['src/a.ts', 'src/a.test.ts']))).passed).toBe(true);
  });
});

describe('standards gates', () => {
  it('flags other UI kits and accepts Sunset', async () => {
    put('src/A.tsx', "import { Button } from '@mui/material';");
    put('src/B.tsx', "import { Button } from '@acme/sunset-ui';");
    expect((await sunsetOnlyGate.run(ctx(['src/A.tsx']))).passed).toBe(false);
    expect((await sunsetOnlyGate.run(ctx(['src/B.tsx']))).passed).toBe(true);
  });
  it('flags hand-rolled login routes unless Potato is referenced', async () => {
    put('src/auth.ts', "router.post('/auth/login', async (req,res)=>{ /* password check */ })");
    put('src/potato.ts', "router.get('/auth/potato', redirectToPotato); router.post('/login', x)");
    expect((await potatoAuthGate.run(ctx(['src/auth.ts']))).passed).toBe(false);
    expect((await potatoAuthGate.run(ctx(['src/potato.ts']))).passed).toBe(true);
  });
  it('buildGates adds standards gates only when the pack is on and honours disabled', () => {
    expect(buildGates(conv([]), []).map((g) => g.name)).not.toContain('sunset-only');
    expect(buildGates(conv(['standards']), []).map((g) => g.name)).toContain('sunset-only');
    expect(buildGates(conv(['standards']), ['sunset-only']).map((g) => g.name)).not.toContain('sunset-only');
  });
});

describe('Knowledge', () => {
  it('slices the most relevant sections from sunset docs and bundled rules', () => {
    put('node_modules/@acme/sunset-ui/llms.txt', '# Sunset\n\n## Button\nUse Button for actions.\n\n## Dialog\nDialog for confirmations.\n\n## Table\nTable shows rows.');
    const k = new Knowledge(root, join(process.cwd(), 'src/packs'));
    const out = k.slice('add a confirmation dialog', 400, ['standards']);
    expect(out).toContain('Dialog');
    expect(out.length).toBeLessThanOrEqual(520);
  });
  it('returns an empty string when no sources exist', () => {
    expect(new Knowledge(root, '/nonexistent').slice('x', 300, [])).toBe('');
  });
  it('finds sunset docs under apps/*/node_modules', () => {
    put('apps/web/node_modules/@acme/sunset-ui/llms.txt', '## Card\nCard groups content.');
    expect(new Knowledge(root, '/nonexistent').slice('card', 300, ['standards'])).toContain('Card');
  });
});
