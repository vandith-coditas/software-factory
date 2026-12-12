import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../src/config/service';
import { packPrompt, readsBlocked } from '../src/stages/build';
import type { Conventions, Task } from '../src/schemas';

const task: Task = { id: 't1', title: 'Add multiply', description: 'Add multiply(a,b) to src/math.js', files: ['src/math.js'], dependsOn: [], test: 'test/math.test.js', acceptance: 'multiply(2,3)=6', status: 'pending' };
const conv: Conventions = { stack: [], packageManager: 'npm', commands: { test: 'npm test' }, standardsDocs: [], standardsSummary: 'S'.repeat(50000), testLayout: '', packs: [], notes: [] };

function ctx(limits?: object) {
  const config = new ConfigService({ dir: mkdtempSync(join(tmpdir(), 'bp-')), env: {} });
  if (limits) config.patch({ limits });
  return { config, knowledge: { slice: (_q: string, n: number) => 'D'.repeat(n), repoRules: () => '' }, store: { escalationAnswer: () => undefined }, runId: 'r' } as any;
}

describe('packPrompt', () => {
  it('stays within the configured context budget however large the repo map and standards are', () => {
    const p = packPrompt(ctx(), task, conv, 'M'.repeat(200000));
    expect(p.length).toBeLessThan(2000 * 4 + 1500); // budget plus the task header and command lines
  });
  it('shrinks further when the budget is lowered', () => {
    const p = packPrompt(ctx({ buildContextTokens: 500 }), task, conv, 'M'.repeat(200000));
    expect(p.length).toBeLessThan(500 * 4 + 1500);
  });
  it('still contains the task itself and the test to add', () => {
    const p = packPrompt(ctx(), task, conv, 'M'.repeat(200000));
    expect(p).toContain('TASK t1: Add multiply');
    expect(p).toContain('test/math.test.js');
  });
});

describe('readsBlocked', () => {
  it('refuses more reads only when the builder has read a lot and written nothing', () => {
    expect(readsBlocked(19, 40, false)).toBe(false);
    expect(readsBlocked(20, 40, false)).toBe(true);
    expect(readsBlocked(35, 40, true)).toBe(false);
  });
});
