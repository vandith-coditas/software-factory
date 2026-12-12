import { Alert, AlertDescription, AlertTitle, Badge, Empty, EmptyDescription, EmptyHeader, EmptyTitle, PageState, Progress, Stack } from '@coditas-ai/sunset-ui';
import { useTrace } from '../../api/hooks';
import { formatDuration, waterfallRows } from '../../lib/traceDerive';

const NOISE = ['tool', 'check'] as const;

/** Every stage, task, attempt and model call as an indented list with each one's share of the run. */
export function TracePanel({ runId }: { runId: string }) {
  const q = useTrace(runId);
  if (q.isPending) return <PageState state="loading" title="Loading trace" />;
  if (q.isError) return <PageState state="error" title="Could not load the trace" description={(q.error as Error).message} />;
  const rows = waterfallRows(q.data.spans, [...NOISE]);
  if (!rows.length) return <Empty><EmptyHeader><EmptyTitle>No trace yet</EmptyTitle><EmptyDescription>Spans appear here as the run works.</EmptyDescription></EmptyHeader></Empty>;
  return (
    <Stack>
      {q.data.degraded && <Alert variant="warning"><AlertTitle>Trace is incomplete</AlertTitle><AlertDescription>Recording failed partway through this run. The run itself was not affected.</AlertDescription></Alert>}
      {rows.map((r) => (
        <Stack key={r.id} direction="row">
          <span>{' '.repeat(r.depth)}{r.label}</span>
          <Badge variant="info">{r.kind}</Badge>
          {r.status === 'error' && <Badge variant="destructive">failed</Badge>}
          {r.status === 'cancelled' && <Badge variant="secondary">cancelled</Badge>}
          <span>{formatDuration(r.durationMs)}</span>
          <Progress value={Math.min(100, Math.round(r.widthPct))} aria-label={`${r.label} share of run`} />
        </Stack>
      ))}
    </Stack>
  );
}
