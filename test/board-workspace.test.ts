import { describe, it, expect } from 'vitest';
import { buildWorkspaceBoard, describeIssues } from '../src/board/workspaceBoard';
import type { RunBoard } from '../src/board/types';

const rb = (id: string, over: Partial<RunBoard['run']> = {}, extra: Partial<RunBoard> = {}): RunBoard => ({
  run: { id, requirement: 'r', status: 'running', station: 'build', elapsedSec: 10, ...over },
  totals: { tasksDone: 1, tasksTotal: 3, tests: { passed: 1, failed: 0 }, commits: 1, tokens: { input: 100, output: 20, calls: 2 }, costUsd: 0 },
  tasks: [{ id: 't2', title: 'Second', column: 'build', phase: 'building', agent: 'builder', attempt: 1, maxAttempts: 4, tokens: { input: 0, output: 0, calls: 0 }, costUsd: 0 }] as any, escalations: 0, ...extra,
});

describe('buildWorkspaceBoard', () => {
  it('places runs in columns by station and fills current task and agent', () => {
    const w = buildWorkspaceBoard([rb('a'), rb('b', { station: 'test' }), rb('c', { station: 'done', status: 'completed' }, { tasks: [] })], 2);
    expect(w.runs.map((r) => [r.id, r.column])).toEqual([['a', 'build'], ['b', 'verify_review'], ['c', 'done']]);
    expect(w.runs[0]).toMatchObject({ currentTask: 'Second', currentAgent: 'builder', tokens: 120, tasksDone: 1, tasksTotal: 3 });
  });
  it('sends a failed run or one with an open escalation to attention', () => {
    const w = buildWorkspaceBoard([rb('a', { status: 'failed' }), rb('b', {}, { escalations: 1 })], 0);
    expect(w.runs.every((r) => r.column === 'attention' && r.needsAttention)).toBe(true);
  });
  it('a run that finished with issues is done, not waiting on anyone', () => {
    const w = buildWorkspaceBoard([rb('a', { status: 'completed_with_issues', station: 'done' }, { tasks: [] })], 0);
    expect(w.runs[0]).toMatchObject({ column: 'done', needsAttention: false });
  });
  it('describes what a finished-with-issues run left open', () => {
    expect(describeIssues({ tickets: 1, notVerified: ['a', 'b', 'c'] })).toBe('Finished with 1 open issue and 3 checks not verified');
    expect(describeIssues({ tickets: 2, notVerified: [] })).toBe('Finished with 2 open issues');
    expect(describeIssues({ tickets: 0, notVerified: ['x'] })).toBe('Finished with 1 check not verified');
    expect(describeIssues({ tickets: 0, notVerified: [] })).toBeUndefined();
  });
  it('a rate-limit wait alone does not need attention', () => { expect(buildWorkspaceBoard([rb('a', { stuckOn: 'rate limit, 40s' })], 0).runs[0].needsAttention).toBe(false); });
  it('stats count active runs, done tasks, tokens and human inputs', () => {
    expect(buildWorkspaceBoard([rb('a'), rb('b', { status: 'completed', station: 'done' })], 3).stats).toEqual({ active: 1, tasksDone: 2, tokens: 240, humanInputs: 3 });
  });
  it('no runs gives empty columns and zero stats', () => { expect(buildWorkspaceBoard([], 0)).toEqual({ runs: [], stats: { active: 0, tasksDone: 0, tokens: 0, humanInputs: 0 } }); });
});
