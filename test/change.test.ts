import { describe, it, expect } from 'vitest';
import { applyDelta } from '../src/stages/change';
import type { Plan } from '../src/schemas';

const t = (id: string, status: any = 'pending', title = id) => ({ id, title, description: id, files: [], dependsOn: [], test: 't', acceptance: 'a', status });

describe('applyDelta', () => {
  const plan: Plan = { tasks: [t('a', 'done'), t('b', 'done'), t('c', 'pending')] } as Plan;
  it('keeps unchanged finished tasks, resets changed ones, adds new, removes deleted', () => {
    const out = applyDelta(plan, { changed: [{ ...t('b'), description: 'new behaviour' }], added: [t('d')], removed: ['c'] } as any);
    expect(out.tasks.map((x) => [x.id, x.status])).toEqual([['a', 'done'], ['b', 'pending'], ['d', 'pending']]);
    expect(out.tasks.find((x) => x.id === 'b')?.description).toBe('new behaviour');
  });
  it('ignores a changed task id that does not exist by adding it', () => {
    const out = applyDelta(plan, { changed: [t('zzz')], added: [], removed: [] } as any);
    expect(out.tasks.map((x) => x.id)).toContain('zzz');
  });
  it('drops dependencies on removed tasks', () => {
    const p: Plan = { tasks: [t('a'), { ...t('b'), dependsOn: ['a'] }] } as Plan;
    expect(applyDelta(p, { changed: [], added: [], removed: ['a'] } as any).tasks[0].dependsOn).toEqual([]);
  });
});
