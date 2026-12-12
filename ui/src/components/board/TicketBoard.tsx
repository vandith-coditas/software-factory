import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Grid, GridItem, Stack } from '@coditas-ai/sunset-ui';
import type { TicketView } from '../../api/types';
import { truncate } from '../../lib/boardDerive';
import { TICKET_COLUMNS, type TicketColumn, type TicketEntry } from '../../lib/ticketDerive';
import { RunCard } from './RunCard';

const heading = { fontFamily: 'var(--sunset-font-heading), sans-serif', fontWeight: 600 } as const;
const muted = { color: 'var(--sunset-muted-foreground)', fontSize: 13, fontFamily: 'var(--sunset-font-inter), sans-serif' } as const;
const EMPTY: Record<TicketColumn, string> = { todo: 'Nothing waiting', in_progress: 'Nothing running', attention: 'Nothing needs you', done: 'Nothing finished yet' };

function QueuedCard({ ticket, position }: { ticket: TicketView; position: number }) {
  return (
    <Card size="sm">
      <CardHeader><CardTitle>{truncate(ticket.title, 70)}</CardTitle></CardHeader>
      <CardContent collapse={false}>
        <Stack>
          <div><Badge variant="secondary">{position === 0 ? 'Next up' : `Waiting, #${position + 1}`}</Badge></div>
          {ticket.description && <div style={muted}>{truncate(ticket.description, 120)}</div>}
        </Stack>
      </CardContent>
    </Card>
  );
}

function BlockedCard({ ticket, busy, onRetry, onSkip }: { ticket: TicketView; busy: boolean; onRetry: (id: string) => void; onSkip: (id: string) => void }) {
  return (
    <Card size="sm" tone="destructive">
      <CardHeader><CardTitle>{truncate(ticket.title, 70)}</CardTitle></CardHeader>
      <CardContent collapse={false}>
        <Stack>
          <div><Badge variant="destructive">Blocked</Badge></div>
          {ticket.note && <div style={muted}>{truncate(ticket.note, 160)}</div>}
          <div style={muted}>The queue waits until you retry or skip this ticket.</div>
          <Stack direction="row" gap={2} wrap>
            <Button size="small" loading={busy} onClick={() => onRetry(ticket.id)}>Retry</Button>
            <Button size="small" variant="secondary" loading={busy} onClick={() => onSkip(ticket.id)}>Skip</Button>
            {ticket.runId && <Button size="small" variant="link" href={`/runs/${ticket.runId}`}>View tasks</Button>}
          </Stack>
        </Stack>
      </CardContent>
    </Card>
  );
}

/** The project's tickets as a board: four columns that always show, so the board keeps its shape as work moves. */
export function TicketBoard({ groups, busy, onRetry, onSkip }: { groups: Record<TicketColumn, TicketEntry[]>; busy: boolean; onRetry: (id: string) => void; onSkip: (id: string) => void }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ minWidth: 900 }}>
        <Grid columns={4}>
          {TICKET_COLUMNS.map((col) => (
            <GridItem key={col.key} span={1}>
              <Stack>
                <Stack direction="row" gap={2} align="center">
                  <span style={heading}>{col.title}</span>
                  <Badge variant={col.key === 'attention' && groups[col.key].length > 0 ? 'destructive' : 'secondary'}>{groups[col.key].length}</Badge>
                </Stack>
                {groups[col.key].length === 0 ? <span style={muted}>{EMPTY[col.key]}</span> : groups[col.key].map((e) => {
                  if (e.kind === 'queued') return <QueuedCard key={e.ticket.id} ticket={e.ticket} position={e.position} />;
                  if (e.kind === 'blocked') return <BlockedCard key={e.ticket.id} ticket={e.ticket} busy={busy} onRetry={onRetry} onSkip={onSkip} />;
                  return <RunCard key={e.run.id} run={e.run} />;
                })}
              </Stack>
            </GridItem>
          ))}
        </Grid>
      </div>
    </div>
  );
}
