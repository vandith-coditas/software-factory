import { describe, it, expect } from 'vitest';
import { renderStatus } from '../src/board/status';
import type { RunBoard } from '../src/board/types';

const board = (over: Partial<RunBoard['run']> = {}, totals: Partial<RunBoard['totals']> = {}, tasks: RunBoard['tasks'] = []): RunBoard => ({
  run: { id: 'r', requirement: 'x', status: 'running', station: 'test', elapsedSec: 5, ...over },
  totals: { tasksDone: 2, tasksTotal: 7, tests: { passed: 14, failed: 2 }, commits: 23, tokens: { input: 0, output: 0, calls: 0 }, costUsd: 0.84, ...totals }, tasks, escalations: 0,
});
const cur = (title: string) => ({ id: 't3', title, column: 'build', phase: 'building', agent: 'builder', attempt: 1, maxAttempts: 4, tokens: { input: 0, output: 0, calls: 0 }, costUsd: 0 }) as any;
const at = new Date(2026, 11, 12, 14, 45);

describe('renderStatus', () => {
  it('renders the slide-20 shape exactly', () => {
    expect(renderStatus(board({}, {}, [cur('cleaning costs')]), 'team-x', at)).toBe(['# status · team team-x · 14:45', 'task:     3 of 7 · cleaning costs', 'station:  test', 'tests:    14 of 16 passing', 'commits:  23 so far', 'cost:     $0.84 so far', 'stuck on: nothing'].join('\n'));
  });
  it('shows what the run is stuck on', () => { expect(renderStatus(board({ stuckOn: 'rate limit, 40s' }, {}, [cur('x')]), 't', at)).toContain('stuck on: rate limit, 40s'); });
  it('a finished run says N of N and done', () => { expect(renderStatus(board({ status: 'completed', station: 'done' }, { tasksDone: 7, tasksTotal: 7 }), 't', at)).toContain('task:     7 of 7 · done'); });
  it('shows $0.00 for free models and zero tests as 0 of 0', () => {
    const s = renderStatus(board({}, { costUsd: 0, tests: { passed: 0, failed: 0 } }), 't', at);
    expect(s).toContain('cost:     $0.00 so far'); expect(s).toContain('tests:    0 of 0 passing');
  });
  it('a stopped run names the task that is blocked, not "queued"', () => {
    const blocked = { ...cur('export button'), column: 'blocked', phase: 'failed' };
    expect(renderStatus(board({ status: 'blocked' }, { tasksDone: 1, tasksTotal: 2 }, [blocked]), 't', at)).toContain('task:     2 of 2 · export button');
  });
  it('with no plan yet it still renders', () => { expect(renderStatus(board({ station: 'spec' }, { tasksDone: 0, tasksTotal: 0 }), 't', at)).toContain('task:     0 of 0 · planning'); });
});
