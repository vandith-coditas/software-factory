import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Conventions, GateResult } from '../schemas';
import { standardsGates } from './standards';
import { touchedExistingTests } from '../stages/verify';

export interface GateContext { workdir: string; changed: string[]; conventions: Conventions; timeoutSec: number; baseSha?: string }
export interface Gate { name: string; blocking: boolean; run(ctx: GateContext): Promise<GateResult> }

export const result = (g: { name: string; blocking: boolean }, passed: boolean, detail: string, verified = true): GateResult =>
  ({ name: g.name, blocking: g.blocking, passed, verified, detail });

export function readChanged(ctx: GateContext, filter: (f: string) => boolean): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  for (const f of ctx.changed.filter(filter)) {
    try { const p = join(ctx.workdir, f); if (statSync(p).size < 300_000) out.push({ file: f, text: readFileSync(p, 'utf8') }); } catch { /* deleted file */ }
  }
  return out;
}

const SECRET = [/gsk_[A-Za-z0-9]{20,}/, /sk-[A-Za-z0-9_-]{20,}/, /AKIA[0-9A-Z]{16}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /(api[_-]?key|secret|token|password)\s*[:=]\s*['"][A-Za-z0-9_\-/.+=]{16,}['"]/i];
export const secretsGate: Gate = {
  name: 'secrets', blocking: true,
  async run(ctx) {
    const hits = readChanged(ctx, () => true).filter(({ text }) => SECRET.some((re) => re.test(text))).map((h) => h.file);
    return result(this, hits.length === 0, hits.length ? `Possible secret in: ${hits.join(', ')}` : 'No secrets found in changed files');
  },
};

const STRAY = [/^\.factory-state\//, /(^|\/)factory\.db/, /(^|\/)events\.jsonl$/, /(^|\/)\.env(\..+)?$/, /(^|\/)factory\.local\.json$/];
export const strayFilesGate: Gate = {
  name: 'stray-files', blocking: true,
  async run(ctx) {
    const bad = ctx.changed.filter((f) => STRAY.some((re) => re.test(f)));
    return result(this, bad.length === 0, bad.length ? `Factory or secret files in diff: ${bad.join(', ')}` : 'No stray files');
  },
};

const isTest = (f: string) => /(\.test\.|\.spec\.|(^|\/)(tests?|__tests__)\/)/.test(f);
const isSource = (f: string) => /\.(ts|tsx|js|jsx|mjs)$/.test(f) && !isTest(f) && !/\.config\./.test(f);
export const testsAddedGate: Gate = {
  name: 'tests-added', blocking: false,
  async run(ctx) {
    const src = ctx.changed.filter(isSource), tests = ctx.changed.filter(isTest);
    return result(this, src.length === 0 || tests.length > 0, src.length && !tests.length ? `Source changed without tests: ${src.slice(0, 5).join(', ')}` : 'Tests accompany source changes');
  },
};

/** Existing tests stay as they are: new behaviour gets new tests. Needs the base commit; without one it cannot tell and says so. */
export const existingTestsGate: Gate = {
  name: 'existing-tests-untouched', blocking: true,
  async run(ctx) {
    if (!ctx.baseSha) return result(this, true, 'No base commit to compare with (not verified)', false);
    const touched = await touchedExistingTests(ctx.workdir, ctx.baseSha);
    return result(this, touched.length === 0, touched.length ? `Existing test files were changed or removed: ${touched.slice(0, 8).join(', ')}. Add new test files instead.` : 'No existing test files were changed');
  },
};

export function buildGates(conventions: Conventions, disabled: string[]): Gate[] {
  const all: Gate[] = [secretsGate, strayFilesGate, testsAddedGate, existingTestsGate];
  if (conventions.packs.includes('standards')) all.push(...standardsGates);
  return all.filter((g) => !disabled.includes(g.name));
}
