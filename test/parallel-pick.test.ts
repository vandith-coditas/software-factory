import { describe, it, expect } from 'vitest';
import { filesOverlap, pickBatch } from '../src/stages/parallel';
import type { Plan, Task } from '../src/schemas';

const t = (id: string, files: string[], dependsOn: string[] = [], status: Task['status'] = 'pending'): Task =>
  ({ id, title: id, description: id, files, dependsOn, test: 'x', acceptance: 'x', status } as Task);
const plan = (...tasks: Task[]): Plan => ({ tasks } as Plan);

describe('filesOverlap', () => {
  it('same file overlaps; different files do not', () => {
    expect(filesOverlap(['src/a.ts'], ['src/a.ts'])).toBe(true);
    expect(filesOverlap(['src/a.ts'], ['src/b.ts'])).toBe(false);
  });
  it('a folder overlaps everything under it, and separators and ./ are ignored', () => {
    expect(filesOverlap(['src/feature'], ['src/feature/x.ts'])).toBe(true);
    expect(filesOverlap(['src\\feature\\'], ['./src/feature/x.ts'])).toBe(true);
    expect(filesOverlap(['src/feat'], ['src/feature/x.ts'])).toBe(false); // a name prefix is not a folder
  });
  it('REVIEW FOCUS 3: an empty file list could touch anything, so it overlaps everything', () => {
    expect(filesOverlap([], ['src/a.ts'])).toBe(true);
    expect(filesOverlap(['src/a.ts'], [])).toBe(true);
  });
});

describe('pickBatch', () => {
  it('with max 1 it is the single next runnable task, as before', () => {
    expect(pickBatch(plan(t('a', ['a']), t('b', ['b'])), 1).map((x) => x.id)).toEqual(['a']);
  });
  it('takes independent tasks with different files, up to max', () => {
    const p = plan(t('a', ['a']), t('b', ['b']), t('c', ['c']));
    expect(pickBatch(p, 2).map((x) => x.id)).toEqual(['a', 'b']);
    expect(pickBatch(p, 8).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
  it('skips a task that overlaps one already in the batch but still takes later ones', () => {
    const p = plan(t('a', ['src/x.ts']), t('b', ['src/x.ts']), t('c', ['src/y.ts']));
    expect(pickBatch(p, 3).map((x) => x.id)).toEqual(['a', 'c']);
  });
  it('never takes a task whose dependency is not done', () => {
    const p = plan(t('a', ['a']), t('b', ['b'], ['a']), t('c', ['c']));
    expect(pickBatch(p, 3).map((x) => x.id)).toEqual(['a', 'c']);
    const q = plan(t('a', ['a'], [], 'done'), t('b', ['b'], ['a']));
    expect(pickBatch(q, 3).map((x) => x.id)).toEqual(['b']);
  });
  it('a failed dependency does not block its dependents', () => {
    const p = plan(t('a', ['a'], [], 'failed'), t('b', ['b'], ['a']));
    expect(pickBatch(p, 3).map((x) => x.id)).toEqual(['b']);
  });
  it('ignores tasks that are running, done, failed or parked', () => {
    const p = plan(t('a', ['a'], [], 'running'), t('b', ['b'], [], 'failed'), t('c', ['c']));
    expect(pickBatch(p, 3).map((x) => x.id)).toEqual(['c']);
  });
  it('a serial-only task runs alone, and only when it is first in line', () => {
    const p = plan(t('a', ['a']), t('b', ['b']), t('c', ['c']));
    expect(pickBatch(p, 3, new Set(['a'])).map((x) => x.id)).toEqual(['a']);
    expect(pickBatch(p, 3, new Set(['b'])).map((x) => x.id)).toEqual(['a', 'c']);
  });
  it('returns nothing when nothing is runnable', () => {
    expect(pickBatch(plan(t('a', ['a'], [], 'done')), 3)).toEqual([]);
  });
});
