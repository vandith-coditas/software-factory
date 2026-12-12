import type { ProjectBoard, RunCardData, TicketStatus, TicketView } from '../api/types';

/** A plan can be amended only while a ticket is in progress or blocked; counts are per ticket (amendments are not counted). */
export const canAmend = (counts: Pick<Record<TicketStatus, number>, 'in_progress' | 'blocked'>): boolean => counts.in_progress + counts.blocked > 0;

const BADGES: Record<TicketStatus, { label: string; variant: 'secondary' | 'info' | 'success' | 'destructive' }> = {
  todo: { label: 'To do', variant: 'secondary' },
  in_progress: { label: 'In progress', variant: 'info' },
  done: { label: 'Done', variant: 'success' },
  blocked: { label: 'Blocked', variant: 'destructive' },
  cancelled: { label: 'Skipped', variant: 'secondary' },
};
export const ticketBadge = (s: TicketStatus) => BADGES[s];

// ---- the project board: one card per ticket, in four columns that always show
export type TicketColumn = 'todo' | 'in_progress' | 'attention' | 'done';
export const TICKET_COLUMNS: { key: TicketColumn; title: string }[] = [
  { key: 'todo', title: 'To do' }, { key: 'in_progress', title: 'In progress' }, { key: 'attention', title: 'Needs you' }, { key: 'done', title: 'Done' },
];
export type TicketEntry = { kind: 'queued'; ticket: TicketView; position: number } | { kind: 'blocked'; ticket: TicketView } | { kind: 'run'; run: RunCardData };

/** Sort a project's tickets into the four columns. A blocked ticket shows once, with Retry and Skip; its run card is not shown a second time. */
export function groupTickets(b: Pick<ProjectBoard, 'queue' | 'blocked' | 'cards'>): Record<TicketColumn, TicketEntry[]> {
  const out: Record<TicketColumn, TicketEntry[]> = { todo: [], in_progress: [], attention: [], done: [] };
  const blockedIds = new Set(b.blocked.map((t) => t.id));
  b.queue.forEach((ticket, i) => out.todo.push({ kind: 'queued', ticket, position: i }));
  for (const ticket of b.blocked) out.attention.push({ kind: 'blocked', ticket });
  for (const run of b.cards) {
    if (run.ticketId && blockedIds.has(run.ticketId)) continue;
    if (run.ticketStatus === 'cancelled') continue;
    if (run.needsAttention || run.ticketStatus === 'blocked') out.attention.push({ kind: 'run', run });
    else if (run.ticketStatus === 'done' || (!run.ticketStatus && run.status === 'completed')) out.done.push({ kind: 'run', run });
    else out.in_progress.push({ kind: 'run', run });
  }
  return out;
}
