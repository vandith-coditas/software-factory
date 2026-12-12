import type { Factory } from '../factory';
import type { ItemKind, ProjectRow } from '../store/store';
import { countByView, currentTicket, itemStatus, type ItemView } from './status';

export interface TicketView {
  id: string; kind: ItemKind; title: string; description: string; status: ItemView;
  runId?: string; parentId?: string; note?: string; createdAt: number; amendments: number;
}
type Deps = Pick<Factory, 'store' | 'runner'>;

export function ticketViews(f: Deps, projectId: string): TicketView[] {
  const items = f.store.listItems(projectId);
  return items.map((i) => ({
    id: i.id, kind: i.kind, title: i.title, description: i.description, runId: i.runId, parentId: i.parentId, note: i.note, createdAt: i.createdAt,
    status: itemStatus(i, i.runId ? f.store.getRun(i.runId) : undefined, i.runId ? f.runner.isActive(i.runId) : false),
    amendments: items.filter((a) => a.parentId === i.id).length,
  }));
}

export function projectSummary(f: Deps, p: ProjectRow) {
  const views = ticketViews(f, p.id);
  const cur = currentTicket(views);
  return {
    id: p.id, name: p.name, repo: p.repo, paused: p.paused, envKeys: p.envKeys,
    counts: countByView(views.filter((v) => v.kind === 'ticket')),
    current: cur && { id: cur.id, title: cur.title, status: cur.status, runId: cur.runId },
  };
}
