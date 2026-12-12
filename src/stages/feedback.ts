import { TicketSchema, type Ticket } from '../schemas';
import type { StageContext } from './context';

let seq = 0;
export function makeTicket(ctx: StageContext, i: { source: Ticket['source']; title: string; description: string }): Ticket {
  const ticket = TicketSchema.parse({ id: `tk-${Date.now().toString(36)}-${++seq}`, ...i, description: i.description.slice(0, 3000), createdAt: Date.now() });
  ctx.artifacts.write(ctx.runId, `tickets/${ticket.id}.json`, ticket);
  ctx.bus.emit(ctx.runId, 'ticket.created', { id: ticket.id, title: ticket.title, source: ticket.source });
  return ticket;
}
