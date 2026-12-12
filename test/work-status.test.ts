import { describe, it, expect } from 'vitest';
import type { ItemRow, RunRow } from '../src/store/store';
import { countByView, currentTicket, itemStatus } from '../src/work/status';

const item = (o: Partial<ItemRow> = {}): ItemRow => ({ id: 'i', projectId: 'p', kind: 'ticket', title: 't', description: '', status: 'active', runId: 'r', createdAt: 1, ...o });
const run = (status: string): RunRow => ({ id: 'r', repo: '', requirement: '', status, stage: '', branch: '', workdir: '', createdAt: 1, updatedAt: 1 });

describe('itemStatus', () => {
  it('maps a ticket by its run', () => {
    expect(itemStatus(item({ status: 'todo', runId: undefined }), undefined)).toBe('todo');
    for (const s of ['queued', 'running']) expect(itemStatus(item(), run(s))).toBe('in_progress');
    for (const s of ['completed', 'completed_with_issues']) expect(itemStatus(item(), run(s))).toBe('done');
    for (const s of ['failed', 'blocked', 'interrupted']) expect(itemStatus(item(), run(s))).toBe('blocked');
  });
  it('REVIEW FOCUS 2: an interrupted run is blocked, and a run the runner is executing is in progress whatever the row says', () => {
    expect(itemStatus(item(), run('interrupted'))).toBe('blocked');
    expect(itemStatus(item(), run('completed'), true)).toBe('in_progress');
  });
  it('treats a ticket that could not start, or lost its run, as blocked', () => {
    expect(itemStatus(item({ status: 'failed', runId: undefined }), undefined)).toBe('blocked');
    expect(itemStatus(item(), undefined)).toBe('blocked');
  });
  it('cancelled wins', () => { expect(itemStatus(item({ status: 'cancelled' }), run('running'))).toBe('cancelled'); });
  it('maps amendments by outcome', () => {
    expect(itemStatus(item({ kind: 'amendment', status: 'todo', runId: undefined }), undefined)).toBe('in_progress');
    expect(itemStatus(item({ kind: 'amendment', status: 'applied', runId: undefined }), undefined)).toBe('done');
    expect(itemStatus(item({ kind: 'amendment', status: 'failed', runId: undefined }), undefined)).toBe('blocked');
  });
});

describe('currentTicket and countByView', () => {
  const v = (id: string, status: any, kind: any = 'ticket') => ({ id, status, kind });
  it('prefers the one in progress, then a blocked one; ignores amendments', () => {
    expect(currentTicket([v('a', 'done'), v('b', 'in_progress'), v('c', 'todo')])?.id).toBe('b');
    expect(currentTicket([v('a', 'done'), v('b', 'blocked')])?.id).toBe('b');
    expect(currentTicket([v('a', 'done'), v('b', 'todo')])).toBeUndefined();
    expect(currentTicket([v('a', 'in_progress', 'amendment')])).toBeUndefined();
  });
  it('counts every view, zero when absent', () => {
    expect(countByView([v('a', 'done'), v('b', 'done'), v('c', 'todo')])).toEqual({ todo: 1, in_progress: 0, done: 2, blocked: 0, cancelled: 0 });
  });
});
