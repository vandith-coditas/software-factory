import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { costOf } from '../src/board/cost';
import { Store } from '../src/store/store';
import { ConfigService } from '../src/config/service';

describe('costOf', () => {
  it('prices tokens per million', () => { expect(costOf({ 'p:m': { inputPerM: 2, outputPerM: 10 } }, 'p', 'm', 1_000_000, 500_000)).toBeCloseTo(7); });
  it('a model with no pricing entry costs exactly zero', () => { expect(costOf({}, 'groq', 'openai/gpt-oss-120b', 123456, 789)).toBe(0); });
});
describe('Store.meterDetail', () => {
  it('groups by label, provider and model', () => {
    const s = new Store(join(mkdtempSync(join(tmpdir(), 'md-')), 'f.db'));
    const id = s.createRun({ repo: '', requirement: '', workdir: '', branch: '' }).id;
    const rec = (model: string, i: number) => s.addMeter({ runId: id, role: 'builder', provider: 'p', model, label: 'build.t1', inputTokens: i, outputTokens: 1, ms: 1 });
    rec('a', 10); rec('a', 5); rec('b', 7);
    expect(s.meterDetail(id).sort((x, y) => x.model.localeCompare(y.model))).toEqual([
      { label: 'build.t1', provider: 'p', model: 'a', inputTokens: 15, outputTokens: 2, calls: 2 },
      { label: 'build.t1', provider: 'p', model: 'b', inputTokens: 7, outputTokens: 1, calls: 1 },
    ]);
  });
});
describe('config', () => {
  it('defaults pricing to empty and the team name to software-factory', () => {
    const c = new ConfigService({ dir: mkdtempSync(join(tmpdir(), 'cfg-')), env: {} }).get();
    expect(c.pricing).toEqual({}); expect(c.team.name).toBe('software-factory');
  });
});
