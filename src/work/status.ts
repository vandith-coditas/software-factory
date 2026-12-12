import type { ItemKind, ItemRow, RunRow } from '../store/store';

export type ItemView = 'todo' | 'in_progress' | 'done' | 'blocked' | 'cancelled';
const DONE = new Set(['completed', 'completed_with_issues']);
const LIVE = new Set(['queued', 'running']);

/**
 * What a person sees. Derived from the persisted item and its run so that resume, crash recovery and the
 * older run endpoints (which change run status without knowing about tickets) can never leave it stale.
 * `active` is true while the runner is executing the run: it covers the instant between passes.
 */
export function itemStatus(item: ItemRow, run: RunRow | undefined, active = false): ItemView {
  if (item.status === 'cancelled') return 'cancelled';
  if (item.kind === 'amendment') return item.status === 'applied' ? 'done' : item.status === 'failed' ? 'blocked' : 'in_progress';
  if (item.status === 'todo') return 'todo';
  if (item.status === 'failed' || !run) return 'blocked';
  if (active || LIVE.has(run.status)) return 'in_progress';
  return DONE.has(run.status) ? 'done' : 'blocked';
}

export function currentTicket<T extends { kind: ItemKind; status: ItemView }>(views: T[]): T | undefined {
  const tickets = views.filter((v) => v.kind === 'ticket');
  return tickets.find((v) => v.status === 'in_progress') ?? tickets.find((v) => v.status === 'blocked');
}

export function countByView(views: { status: ItemView }[]): Record<ItemView, number> {
  const out: Record<ItemView, number> = { todo: 0, in_progress: 0, done: 0, blocked: 0, cancelled: 0 };
  for (const v of views) out[v.status]++;
  return out;
}
