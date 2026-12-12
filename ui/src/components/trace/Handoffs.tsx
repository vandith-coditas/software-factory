import { Accordion, AccordionContent, AccordionItem, AccordionTrigger, Badge, Empty, EmptyDescription, EmptyHeader, EmptyTitle, PageState, Stack } from '@coditas-ai/sunset-ui';
import { useTrace } from '../../api/hooks';
import { agentName, groupHandoffs } from '../../lib/traceDerive';
import { BlobView } from './BlobView';

/** What each agent told the next one, grouped by who passed it to whom. Open one to read the full message. */
export function Handoffs({ runId }: { runId: string }) {
  const q = useTrace(runId);
  if (q.isPending) return <PageState state="loading" title="Loading handoffs" />;
  if (q.isError) return <PageState state="error" title="Could not load handoffs" description={(q.error as Error).message} />;
  const groups = groupHandoffs(q.data.handoffs);
  if (!groups.length) return <Empty><EmptyHeader><EmptyTitle>No handoffs yet</EmptyTitle><EmptyDescription>They appear as each stage passes its work on.</EmptyDescription></EmptyHeader></Empty>;
  return (
    <Stack>
      {groups.map((g) => (
        <Stack key={g.key}>
          <span>{agentName(g.from)} → {agentName(g.to)} <Badge variant="info">{g.items.length}</Badge></span>
          <Accordion type="multiple">
            {g.items.map((h, n) => (
              <AccordionItem key={`${h.ts}-${n}`} value={`${g.key}-${h.ts}-${n}`}>
                <AccordionTrigger><Stack direction="row"><Badge variant="secondary">{h.kind}</Badge><span>{h.summary}</span></Stack></AccordionTrigger>
                <AccordionContent>{h.blob ? <BlobView runId={runId} sha={h.blob} /> : <span>{h.summary}</span>}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </Stack>
      ))}
    </Stack>
  );
}
