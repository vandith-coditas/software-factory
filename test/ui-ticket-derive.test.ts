import { describe, it, expect } from 'vitest';
import { canAmend, groupTickets, TICKET_COLUMNS, ticketBadge } from '../ui/src/lib/ticketDerive';

const counts = (o: Partial<Record<string, number>>) => ({ todo: 0, in_progress: 0, done: 0, blocked: 0, cancelled: 0, ...o }) as any;
describe('ticketDerive', () => {
  it('offers amend only while a ticket is in progress or blocked', () => {
    expect(canAmend(counts({ done: 2, in_progress: 1 }))).toBe(true);
    expect(canAmend(counts({ blocked: 1 }))).toBe(true);
    expect(canAmend(counts({ done: 3, todo: 2 }))).toBe(false);
    expect(canAmend(counts({}))).toBe(false);
  });
  it('labels each status for a badge', () => {
    expect(ticketBadge('todo')).toEqual({ label: 'To do', variant: 'secondary' });
    expect(ticketBadge('in_progress').label).toBe('In progress');
    expect(ticketBadge('blocked').variant).toBe('destructive');
    expect(ticketBadge('done').variant).toBe('success');
    expect(ticketBadge('cancelled').label).toBe('Skipped');
  });
});

describe('groupTickets', () => {
  const tk = (id: string) => ({ id, title: id, kind: 'ticket', description: '', status: 'todo', createdAt: 0, amendments: 0 }) as any;
  const run = (o: object) => ({ id: 'r', requirement: 'x', status: 'running', ticketStatus: 'in_progress', needsAttention: false, ...o }) as any;
  it('always has the four columns, in order', () => {
    const g = groupTickets({ queue: [], blocked: [], cards: [] });
    expect(Object.keys(g)).toEqual(TICKET_COLUMNS.map((c) => c.key)); expect(TICKET_COLUMNS.map((c) => c.title)).toEqual(['To do', 'In progress', 'Needs you', 'Done']);
  });
  it('puts queued tickets in To do, in order, with their position', () => {
    const g = groupTickets({ queue: [tk('a'), tk('b')], blocked: [], cards: [] });
    expect(g.todo.map((e: any) => [e.ticket.id, e.position])).toEqual([['a', 0], ['b', 1]]);
  });
  it('sorts runs by what the person has to do about them', () => {
    const g = groupTickets({ queue: [], blocked: [], cards: [run({ id: 'p' }), run({ id: 'd', ticketStatus: 'done', status: 'completed' }), run({ id: 'n', needsAttention: true }), run({ id: 'x', ticketStatus: 'cancelled' })] });
    expect(g.in_progress.map((e: any) => e.run.id)).toEqual(['p']); expect(g.done.map((e: any) => e.run.id)).toEqual(['d']); expect(g.attention.map((e: any) => e.run.id)).toEqual(['n']);
  });
  it('a run that finished with issues goes to Done, not Needs you', () => {
    const g = groupTickets({ queue: [], blocked: [], cards: [run({ id: 'w', ticketStatus: 'done', status: 'completed_with_issues', needsAttention: false })] });
    expect(g.done.map((e: any) => e.run.id)).toEqual(['w']); expect(g.attention).toEqual([]);
  });
  it('shows a blocked ticket once, even when its run is also on the board', () => {
    const g = groupTickets({ queue: [], blocked: [tk('t9')], cards: [run({ id: 'r9', ticketId: 't9', ticketStatus: 'blocked', needsAttention: true })] });
    expect(g.attention).toHaveLength(1); expect(g.attention[0].kind).toBe('blocked');
  });
});
