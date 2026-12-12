import { describe, it, expect } from 'vitest';
import { buildRunBoard, columnFor } from '../src/board/runBoard';
import type { BoardInput } from '../src/board/types';

const NOW = 1_000_000;
let n = 0;
const ev = (type: string, data: Record<string, unknown>, ts: number) => ({ id: ++n, runId: 'r', ts, type, data });
const task = (id: string, status: string, extra: object = {}) => ({ id, title: `Task ${id}`, description: '', files: [], dependsOn: [], test: 't', acceptance: 'a', status, ...extra }) as any;
const run = (over: object = {}) => ({ id: 'r', repo: '', requirement: 'add multiply', status: 'running', stage: 'build', branch: '', workdir: '', createdAt: NOW - 120_000, updatedAt: NOW, ...over }) as any;
const base = (over: Partial<BoardInput> = {}): BoardInput => ({ run: run(), plan: { tasks: [] }, events: [], meter: [], escalations: [], pricing: {}, maxAttempts: 4, now: NOW, ...over });
const card = (b: ReturnType<typeof buildRunBoard>, id: string) => b.tasks.find((t) => t.id === id)!;

describe('columnFor', () => {
  it('maps phases to columns, blocked wins', () => {
    expect(columnFor('queued', false)).toBe('backlog'); expect(columnFor('building', false)).toBe('build'); expect(columnFor('fixing', false)).toBe('build');
    expect(columnFor('committing', false)).toBe('build'); expect(columnFor('waiting_rate_limit', false)).toBe('build'); expect(columnFor('verifying', false)).toBe('verify');
    expect(columnFor('done', false)).toBe('done'); expect(columnFor('building', true)).toBe('blocked'); expect(columnFor('failed', false)).toBe('blocked');
  });
});

describe('buildRunBoard', () => {
  it('building: one task in Build with its agent, attempt and live tokens', () => {
    const b = buildRunBoard(base({
      plan: { tasks: [task('t1', 'running'), task('t2', 'pending')] },
      events: [ev('task.started', { taskId: 't1', title: 'Task t1' }, NOW - 50_000), ev('task.attempt', { taskId: 't1', attempt: 1 }, NOW - 49_000), ev('task.phase', { taskId: 't1', phase: 'building', attempt: 1, agent: 'builder' }, NOW - 49_000), ev('agent.step', { taskId: 't1', agent: 'builder', summary: 'wrote src/math.js' }, NOW - 5_000)],
      meter: [{ label: 'build.t1', provider: 'p', model: 'm', inputTokens: 1200, outputTokens: 300, calls: 3 }],
    }));
    expect(card(b, 't1')).toMatchObject({ column: 'build', phase: 'building', agent: 'builder', attempt: 1, maxAttempts: 4, tokens: { input: 1200, output: 300, calls: 3 }, lastEvent: { text: 'wrote src/math.js' } });
    expect(card(b, 't2')).toMatchObject({ column: 'backlog', phase: 'queued', agent: 'manager' });
    expect(b.totals).toMatchObject({ tasksDone: 0, tasksTotal: 2, tokens: { input: 1200, output: 300, calls: 3 } });
    expect(b.run.stuckOn).toBeUndefined(); expect(b.run.elapsedSec).toBe(120);
  });
  it('fixing: attempt 2 after a failed verify shows the failing test counts', () => {
    const b = buildRunBoard(base({
      plan: { tasks: [task('t1', 'running')] },
      events: [ev('task.attempt', { taskId: 't1', attempt: 1 }, 1), ev('verify.result', { taskId: 't1', passed: false, tests: { passed: 2, failed: 1 } }, 2), ev('task.attempt', { taskId: 't1', attempt: 2 }, 3), ev('task.phase', { taskId: 't1', phase: 'fixing', attempt: 2, agent: 'builder' }, 3)],
    }));
    expect(card(b, 't1')).toMatchObject({ column: 'build', phase: 'fixing', attempt: 2, tests: { passed: 2, failed: 1 } });
    expect(b.totals.tests).toEqual({ passed: 2, failed: 1 });
  });
  it('verifying: lands in Verify with the tester agent', () => {
    const b = buildRunBoard(base({ plan: { tasks: [task('t1', 'running')] }, events: [ev('task.phase', { taskId: 't1', phase: 'verifying', attempt: 1, agent: 'tester' }, 1)] }));
    expect(card(b, 't1')).toMatchObject({ column: 'verify', agent: 'tester' });
  });
  it('rate limit: a fresh wait shows waiting_rate_limit and the seconds left', () => {
    const b = buildRunBoard(base({ plan: { tasks: [task('t1', 'running')] }, events: [ev('task.phase', { taskId: 't1', phase: 'building', attempt: 1, agent: 'builder' }, NOW - 20_000), ev('llm.rate_limited', { label: 'build.t1', waitMs: 8000, reason: 'pacing' }, NOW - 1_000)] }));
    expect(card(b, 't1')).toMatchObject({ phase: 'waiting_rate_limit', column: 'build', waitSec: 7 });
  });
  it('a rate-limit wait that is long over does not stick', () => {
    const b = buildRunBoard(base({ plan: { tasks: [task('t1', 'running')] }, events: [ev('task.phase', { taskId: 't1', phase: 'building', attempt: 1, agent: 'builder' }, NOW - 90_000), ev('llm.rate_limited', { label: 'build.t1', waitMs: 8000, reason: 'pacing' }, NOW - 60_000)] }));
    expect(card(b, 't1').phase).toBe('building');
  });
  it('a long rate-limit wait is reported as what the run is stuck on', () => {
    const b = buildRunBoard(base({ plan: { tasks: [task('t1', 'running')] }, events: [ev('llm.rate_limited', { label: 'build.t1', waitMs: 50_000, reason: 'provider' }, NOW - 1_000)] }));
    expect(b.run.stuckOn).toMatch(/rate limit/);
  });
  it('a task that was re-run after an earlier failure is not blocked by the old open escalation', () => {
    const esc = [{ id: 1, runId: 'r', ts: 1, taskId: 't1', kind: 'task_failure', reason: 'no progress', status: 'open', answer: null }];
    expect(card(buildRunBoard(base({ plan: { tasks: [task('t1', 'running')] }, escalations: esc })), 't1').column).not.toBe('blocked');
    expect(card(buildRunBoard(base({ plan: { tasks: [task('t1', 'done')] }, escalations: esc })), 't1').column).toBe('done');
  });
  it('escalation: an open escalation blocks the card and is the stuck reason', () => {
    const b = buildRunBoard(base({ plan: { tasks: [task('t1', 'failed', { note: 'no progress' })] }, escalations: [{ id: 1, runId: 'r', ts: 1, taskId: 't1', kind: 'task_failure', reason: 'no progress', status: 'open', answer: null }] }));
    expect(card(b, 't1').column).toBe('blocked'); expect(b.escalations).toBe(1); expect(b.run.stuckOn).toBe('task t1: no progress');
  });
  it('a failed task with no escalation is still the stuck reason', () => {
    expect(buildRunBoard(base({ plan: { tasks: [task('t1', 'failed', { note: 'still failing' })] } })).run.stuckOn).toBe('task t1 failed: still failing');
  });
  it('completion: done cards carry commit and tests, totals add up, station follows the event', () => {
    const b = buildRunBoard(base({
      run: run({ status: 'completed', stage: 'finished', updatedAt: NOW - 10_000 }),
      plan: { tasks: [task('t1', 'done', { commit: 'abc123' }), task('t2', 'done', { commit: 'def456' })] },
      events: [ev('verify.result', { taskId: 't1', tests: { passed: 3, failed: 0 } }, 1), ev('verify.result', { taskId: 't2', tests: { passed: 2, failed: 0 } }, 2), ev('task.done', { taskId: 't1', commit: 'abc123' }, 3), ev('station.changed', { station: 'done' }, 4)],
      meter: [{ label: 'build.t1', provider: 'p', model: 'm', inputTokens: 1000, outputTokens: 100, calls: 2 }],
      pricing: { 'p:m': { inputPerM: 1, outputPerM: 2 } },
    }));
    expect(b.totals).toMatchObject({ tasksDone: 2, tasksTotal: 2, commits: 2, tests: { passed: 5, failed: 0 } });
    expect(b.totals.costUsd).toBeCloseTo(0.0012);
    expect(card(b, 't1')).toMatchObject({ column: 'done', commit: 'abc123', phase: 'done' });
    expect(b.run.station).toBe('done'); expect(b.run.elapsedSec).toBe(110);
  });
  it('a finished task credits the builder, not the last station it passed through', () => {
    const b = buildRunBoard(base({ plan: { tasks: [task('t1', 'done', { commit: 'x' })] }, events: [ev('task.phase', { taskId: 't1', phase: 'verifying', attempt: 1, agent: 'tester' }, 1)] }));
    expect(card(b, 't1').agent).toBe('builder');
  });
  it('no plan yet gives an empty board', () => {
    const b = buildRunBoard(base({ plan: null, run: run({ stage: 'spec' }) }));
    expect(b.tasks).toEqual([]); expect(b.totals.tasksTotal).toBe(0); expect(b.run.station).toBe('spec');
  });
  it('with no phase events at all, plan status alone places the card', () => {
    const b = buildRunBoard(base({ plan: { tasks: [task('t1', 'done', { commit: 'x' }), task('t2', 'running'), task('t3', 'pending'), task('t4', 'parked')] } }));
    expect(b.tasks.map((t) => [t.id, t.column])).toEqual([['t1', 'done'], ['t2', 'build'], ['t3', 'backlog'], ['t4', 'blocked']]);
  });
});
