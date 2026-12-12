import { describe, it, expect } from 'vitest';
import { STAGES, eventLabel, stageStates, statusVariant, taskCounts } from '../ui/src/lib/derive';

describe('stageStates', () => {
  it('marks earlier stages done, the current one running, later ones pending', () => {
    const s = stageStates('build', 'running');
    expect(s.discover).toBe('done'); expect(s.build).toBe('running'); expect(s.review).toBe('pending');
  });
  it('treats feedback as build and finished as all done', () => {
    expect(stageStates('feedback', 'running').build).toBe('running');
    expect(Object.values(stageStates('finished', 'completed')).every((v) => v === 'done')).toBe(true);
  });
  it('does not show a running stage when the run is not running', () => {
    expect(stageStates('build', 'interrupted').build).toBe('pending');
  });
  it('covers every stage', () => expect(Object.keys(stageStates('discover', 'running'))).toEqual([...STAGES]));
});

describe('statusVariant', () => {
  it('maps run statuses to badge variants', () => {
    expect(statusVariant('completed')).toBe('success');
    expect(statusVariant('completed_with_issues')).toBe('warning');
    expect(statusVariant('running')).toBe('info');
    expect(statusVariant('failed')).toBe('destructive');
    expect(statusVariant('whatever')).toBe('secondary');
  });
});

describe('eventLabel', () => {
  it('labels known events and attributes human inputs to the operator', () => {
    expect(eventLabel({ id: 1, runId: 'r', ts: 1, type: 'task.done', data: { taskId: 't1', commit: 'abc' } })).toMatchObject({ actor: 'Factory', title: expect.stringContaining('t1') });
    expect(eventLabel({ id: 2, runId: 'r', ts: 1, type: 'human_input', data: { kind: 'model_switch', detail: 'builder -> x' } }).actor).toBe('Operator');
  });
  it('labels rate-limit waits', () => { expect(eventLabel({ id: 4, runId: 'r', ts: 1, type: 'llm.rate_limited', data: { waitMs: 9323, model: 'm' } }).title).toMatch(/rate limit/); });
  it('falls back to the raw type for unknown events', () => {
    expect(eventLabel({ id: 3, runId: 'r', ts: 1, type: 'weird.thing', data: {} }).title).toBe('weird.thing');
  });
});

describe('taskCounts', () => {
  it('counts statuses and tolerates a missing plan', () => {
    expect(taskCounts(null)).toEqual({ total: 0, done: 0, failed: 0, running: 0 });
    expect(taskCounts({ tasks: [{ status: 'done' }, { status: 'failed' }, { status: 'parked' }, { status: 'running' }] } as any)).toEqual({ total: 4, done: 1, failed: 2, running: 1 });
  });
});
