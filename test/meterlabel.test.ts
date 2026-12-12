import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/store';

describe('Store.meterByLabel', () => {
  it('sums tokens and calls per label for one run', () => {
    const s = new Store(join(mkdtempSync(join(tmpdir(), 'ml-')), 'f.db'));
    const a = s.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
    const b = s.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
    const rec = (runId: string, label: string, i: number, o: number) => s.addMeter({ runId, role: 'builder', provider: 'p', model: 'm', label, inputTokens: i, outputTokens: o, ms: 1 });
    rec(a, 'build.t1', 100, 10); rec(a, 'build.t1', 50, 5); rec(a, 'spec', 7, 1); rec(b, 'build.t1', 999, 9);
    expect(s.meterByLabel(a).sort((x, y) => x.label.localeCompare(y.label))).toEqual([
      { label: 'build.t1', inputTokens: 150, outputTokens: 15, calls: 2 },
      { label: 'spec', inputTokens: 7, outputTokens: 1, calls: 1 },
    ]);
  });
});
