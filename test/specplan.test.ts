import { describe, it, expect } from 'vitest';
import { validatePlan, orderTasks, nextRunnable } from '../src/stages/plan';
import type { Plan } from '../src/schemas';

const t = (id: string, dependsOn: string[] = [], status: any = 'pending') => ({ id, title: id, description: id, files: [], dependsOn, test: 't', acceptance: 'a', status });

describe('validatePlan', () => {
  it('accepts a valid DAG', () => expect(validatePlan({ tasks: [t('a'), t('b', ['a'])] })).toBeUndefined());
  it('rejects duplicate ids, unknown deps and cycles', () => {
    expect(validatePlan({ tasks: [t('a'), t('a')] })).toMatch(/duplicate/i);
    expect(validatePlan({ tasks: [t('a', ['zzz'])] })).toMatch(/unknown/i);
    expect(validatePlan({ tasks: [t('a', ['b']), t('b', ['a'])] })).toMatch(/cycle/i);
  });
  it('rejects empty and oversized plans', () => {
    expect(validatePlan({ tasks: [] })).toMatch(/no tasks/i);
    expect(validatePlan({ tasks: Array.from({ length: 13 }, (_, i) => t(`t${i}`)) })).toMatch(/too many/i);
  });
});

describe('ordering', () => {
  it('orders topologically and keeps original order otherwise', () => {
    expect(orderTasks({ tasks: [t('c', ['b']), t('b', ['a']), t('a')] }).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
  it('nextRunnable skips tasks whose dependencies are not done', () => {
    const p: Plan = { tasks: [t('a', [], 'done'), t('b', ['a']), t('c', ['b'])] } as Plan;
    expect(nextRunnable(p)?.id).toBe('b');
    expect(nextRunnable({ tasks: [t('a', [], 'failed'), t('b', ['a'])] } as Plan)).toBeUndefined();
  });
});
