import { describe, it, expect } from 'vitest';
import { COLUMNS, currentAction, feedEntries, fmtCost, fmtDuration, fmtTokens, groupRuns, groupTasks, isActive, phaseText, plural, reviewFixSummary, splitTasks, taskKind, taskLabel, stepperStates, stuckLabel, truncate } from '../ui/src/lib/boardDerive';

const card = (over: object = {}) => ({ id: 't1', title: 'T', column: 'build', phase: 'building', agent: 'builder', attempt: 1, maxAttempts: 4, tokens: { input: 0, output: 0, calls: 0 }, costUsd: 0, ...over }) as any;
const board = (over: object = {}, tasks: any[] = []) => ({ run: { id: 'r', requirement: 'x', status: 'running', station: 'build', elapsedSec: 5, ...over }, totals: { tasksDone: 0, tasksTotal: tasks.length, tests: { passed: 0, failed: 0 }, commits: 0, tokens: { input: 0, output: 0, calls: 0 }, costUsd: 0 }, tasks, escalations: 0 }) as any;
let n = 0;
const ev = (type: string, data: any = {}, ts = 1000) => ({ id: ++n, runId: 'r', ts, type, data });

describe('phaseText', () => {
  it('shows attempts while building and revising', () => {
    expect(phaseText(card({ attempt: 2 }))).toBe('building, attempt 2 of 4');
    expect(phaseText(card({ phase: 'fixing', attempt: 2 }))).toBe('revising, attempt 2 of 4');
  });
  it('explains a rate-limit wait with seconds', () => { expect(phaseText(card({ phase: 'waiting_rate_limit', waitSec: 8 }))).toBe('waiting on rate limit, 8s'); });
  it('covers the plain phases', () => {
    expect(phaseText(card({ phase: 'verifying' }))).toBe('verifying'); expect(phaseText(card({ phase: 'queued', attempt: 0 }))).toBe('queued');
    expect(phaseText(card({ phase: 'done' }))).toBe('done'); expect(phaseText(card({ phase: 'failed' }))).toBe('failed');
  });
});

describe('groupTasks', () => {
  it('puts every task in exactly one column and keeps all five keys', () => {
    const g = groupTasks([card({ id: 'a', column: 'backlog' }), card({ id: 'b', column: 'blocked' }), card({ id: 'c', column: 'done' })]);
    expect(Object.keys(g)).toEqual(COLUMNS.map((c) => c.key));
    expect(g.backlog.map((t) => t.id)).toEqual(['a']); expect(g.blocked.map((t) => t.id)).toEqual(['b']); expect(g.build).toEqual([]);
  });
  it('a task that changes column between payloads appears once', () => {
    const before = groupTasks([card({ id: 'a', column: 'build' })]); const after = groupTasks([card({ id: 'a', column: 'verify' })]);
    expect(before.build).toHaveLength(1); expect(after.build).toHaveLength(0); expect(after.verify).toHaveLength(1);
  });
});

describe('formatting', () => {
  it('zero and missing values read as zero', () => {
    expect(fmtTokens(0)).toBe('0'); expect(fmtTokens(undefined as any)).toBe('0'); expect(fmtTokens(NaN)).toBe('0');
    expect(fmtCost(0)).toBe('$0.00'); expect(fmtCost(undefined as any)).toBe('$0.00');
  });
  it('abbreviates large counts', () => { expect(fmtTokens(842)).toBe('842'); expect(fmtTokens(12400)).toBe('12.4k'); expect(fmtTokens(1_200_000)).toBe('1.2M'); });
  it('formats cost and duration', () => {
    expect(fmtCost(0.844)).toBe('$0.84'); expect(fmtCost(12.3)).toBe('$12.30');
    expect(fmtDuration(45)).toBe('45s'); expect(fmtDuration(185)).toBe('3m 05s'); expect(fmtDuration(3720)).toBe('1h 02m');
  });
  it('truncates long text with an ellipsis and leaves short text alone', () => { expect(truncate('x'.repeat(200), 80)).toHaveLength(81); expect(truncate('short', 80)).toBe('short'); });
});

describe('isActive and groupRuns', () => {
  it('active means build or verify column', () => { expect(isActive(card({ column: 'build' }))).toBe(true); expect(isActive(card({ column: 'verify' }))).toBe(true); expect(isActive(card({ column: 'done' }))).toBe(false); });
  it('groups runs by workspace column with all eight keys', () => {
    const g = groupRuns([{ id: 'a', column: 'build' }, { id: 'b', column: 'attention' }] as any);
    expect(Object.keys(g)).toHaveLength(8); expect(g.build).toHaveLength(1); expect(g.attention).toHaveLength(1);
  });
});

describe('stepperStates', () => {
  it('marks stations before the current as complete, the current as current, later as upcoming', () => {
    const s = stepperStates('test', 'running');
    expect(s.discover).toBe('complete'); expect(s.build).toBe('complete'); expect(s.test).toBe('current'); expect(s.review).toBe('upcoming');
  });
  it('a finished run is complete everywhere, a stopped run has no current step', () => {
    expect(Object.values(stepperStates('done', 'completed')).every((v) => v === 'complete')).toBe(true);
    expect(Object.values(stepperStates('build', 'failed')).includes('current')).toBe(false);
  });
});

describe('currentAction', () => {
  it('describes the working task with its agent and last step', () => {
    const a = currentAction(board({}, [card({ lastEvent: { ts: 1, text: 'wrote src/math.js' }, title: 'Add multiply' })]));
    expect(a.text).toBe('Builder is on t1 Add multiply: wrote src/math.js'); expect(a.working).toBe(true);
  });
  it('says it is waiting out a rate limit', () => { expect(currentAction(board({}, [card({ phase: 'waiting_rate_limit', waitSec: 8 })])).text).toBe('Waiting on the rate limit, 8s'); });
  it('describes the run-level station when no task is active', () => {
    expect(currentAction(board({ station: 'spec' })).text).toBe('Writing the specification');
    expect(currentAction(board({ station: 'plan' })).text).toBe('Planning the tasks');
    expect(currentAction(board({ station: 'review' })).text).toBe('Reviewing the changes');
  });
  it('does not claim to be working when the run has stopped', () => {
    const a = currentAction(board({ status: 'failed', stuckOn: 'task t1 failed: x' }, [card({ column: 'blocked', phase: 'failed' })]));
    expect(a.working).toBe(false); expect(a.text).toBe('Stopped: task t1 failed: x');
    expect(currentAction(board({ status: 'completed', station: 'done' })).text).toBe('Finished');
  });
});

describe('feedEntries', () => {
  const run = [
    ev('station.changed', { station: 'build' }, 1), ev('task.started', { taskId: 't1', title: 'Add multiply' }, 2), ev('task.phase', { taskId: 't1', phase: 'building', attempt: 1, agent: 'builder' }, 3),
    ev('agent.step', { taskId: 't1', agent: 'builder', summary: 'wrote src/math.js' }, 4), ev('verify.result', { taskId: 't1', passed: false, tests: { passed: 2, failed: 1 } }, 5),
    ev('task.phase', { taskId: 't1', phase: 'fixing', attempt: 2, agent: 'builder' }, 6), ev('llm.rate_limited', { label: 'build.t1', waitMs: 8000, model: 'm', reason: 'pacing' }, 7),
    ev('llm.probed', {}, 8), ev('task.done', { taskId: 't1', commit: 'abcdef1234', tests: { passed: 3, failed: 0 } }, 9),
  ];
  it('turns engine events into one readable line each, hiding internal chatter', () => {
    const f = feedEntries(run, 'all');
    expect(f.map((e) => e.title)).toEqual([
      'moved to the build station', 'started task t1', 'building', 'wrote', 'verification failed', 'fixing', 'waiting on the rate limit', 'completed task t1',
    ]);
    expect(f[2].chips).toEqual([{ text: 'attempt 1', tone: 'secondary' }]);
    expect(f[3]).toMatchObject({ kind: 'step', actor: 'Builder', taskId: 't1', target: 'src/math.js', station: 'build' });
    expect(f[4]).toMatchObject({ kind: 'verify', tone: 'destructive' });
    expect(f[4].chips.map((c) => c.text)).toEqual(['2 passed', '1 failed']);
    expect(f[7]).toMatchObject({ kind: 'done', tone: 'success' });
    expect(f[7].chips.map((c) => c.text)).toEqual(['abcdef12', '3 tests passed']);
  });
  it('milestones hides agent steps, phases and waits', () => {
    expect(feedEntries(run, 'milestones').map((e) => e.title)).toEqual(['moved to the build station', 'started task t1', 'verification failed', 'completed task t1']);
  });
  it('an older run without station events falls back to stage events', () => {
    expect(feedEntries([ev('stage.started', { stage: 'spec' })], 'all')[0].title).toBe('started spec');
    expect(feedEntries([ev('station.changed', { station: 'spec' }), ev('stage.started', { stage: 'spec' })], 'all')).toHaveLength(1);
  });
  it('shows discover progress: installing, install result, summarising', () => {
    const f = feedEntries([
      ev('discover.installing', { command: 'npm ci' }), ev('discover.install', { ok: true }),
      ev('discover.install', { ok: false }), ev('discover.summarising', {}),
    ], 'all');
    expect(f.map((e) => e.title)).toEqual(['installing dependencies', 'installed dependencies', 'dependency install failed', 'summarising the repo standards']);
    expect(f[0]).toMatchObject({ target: 'npm ci', tone: 'default' });
    expect(f[2].tone).toBe('warning');
    expect(feedEntries([ev('discover.installing', {})], 'milestones')).toHaveLength(1);
  });
  it('never throws on unknown event types or empty data', () => { expect(feedEntries([ev('something.new', {})], 'all')).toEqual([]); });
});

describe('stuckLabel and plural', () => {
  it('calls a rate-limit pause waiting, not stuck', () => {
    expect(stuckLabel('rate limit, 860s')).toBe('Waiting on rate limit, 860s');
    expect(stuckLabel('task t1: token budget exceeded')).toBe('Stuck on: task t1: token budget exceeded');
  });
  it('pluralises counts', () => { expect(plural(1, 'call')).toBe('1 call'); expect(plural(0, 'call')).toBe('0 calls'); expect(plural(3, 'call')).toBe('3 calls'); });
});

describe('task naming', () => {
  it('reads planned tasks, review fixes and retries in plain words', () => {
    expect(taskLabel('t1')).toBe('Task 1'); expect(taskLabel('rf1-2')).toBe('Review fix 2'); expect(taskLabel('t3-fix1')).toBe('Retry of Task 3');
    expect(taskLabel('rf1-2-fix1')).toBe('Retry of Review fix 2'); expect(taskLabel('login-form')).toBe('login-form');
  });
  it('tells the kinds apart', () => { expect(taskKind('t1')).toBe('planned'); expect(taskKind('rf2-10')).toBe('review_fix'); expect(taskKind('t3-fix2')).toBe('retry'); });
  it('splits review fixes from the plan and keeps retries with the plan', () => {
    const { planned, reviewFixes } = splitTasks([card({ id: 't1' }), card({ id: 'rf1-1' }), card({ id: 't1-fix1' }), card({ id: 'rf1-2' }), card({ id: 'rf1-2-fix1' })]);
    expect(planned.map((t) => t.id)).toEqual(['t1', 't1-fix1']); expect(reviewFixes.map((t) => t.id)).toEqual(['rf1-1', 'rf1-2', 'rf1-2-fix1']);
  });
  it('summarises review fixes', () => {
    expect(reviewFixSummary([card({ column: 'done' }), card({ column: 'build' }), card({ column: 'backlog' })])).toBe('1 of 3 done, 1 in progress');
    expect(reviewFixSummary([card({ column: 'blocked' })])).toBe('0 of 1 done, 1 blocked');
  });
});
