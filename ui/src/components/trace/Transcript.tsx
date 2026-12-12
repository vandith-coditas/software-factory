import { Accordion, AccordionContent, AccordionItem, AccordionTrigger, Badge, Empty, EmptyDescription, EmptyHeader, EmptyTitle, PageState, Stack } from '@coditas-ai/sunset-ui';
import { useTranscript } from '../../api/hooks';
import type { TranscriptItem } from '../../api/types';
import { BlobView } from './BlobView';

const KIND: Record<TranscriptItem['kind'], { label: string; variant: 'default' | 'secondary' | 'success' | 'destructive' | 'info' }> = {
  attempt: { label: 'Attempt', variant: 'info' }, prompt: { label: 'Prompt', variant: 'secondary' }, thought: { label: 'Thinking', variant: 'default' },
  tool: { label: 'Tool', variant: 'default' }, handoff: { label: 'Handoff', variant: 'secondary' }, verify: { label: 'Check', variant: 'default' },
  commit: { label: 'Commit', variant: 'success' }, merge: { label: 'Merge', variant: 'default' },
};

const variantOf = (i: TranscriptItem) => (i.ok === false ? 'destructive' : i.ok === true && (i.kind === 'verify' || i.kind === 'tool') ? 'success' : KIND[i.kind].variant);

/** What the agents did on one task, step by step: each prompt, thought, tool call (with the change it made), check and handoff. */
export function Transcript({ runId, taskId }: { runId: string; taskId: string }) {
  const q = useTranscript(runId, taskId);
  if (q.isPending) return <PageState state="loading" title="Loading transcript" />;
  if (q.isError) return <PageState state="error" title="Could not load the transcript" description={(q.error as Error).message} />;
  const items = q.data.items;
  if (!items.length) return <Empty><EmptyHeader><EmptyTitle>Nothing recorded yet</EmptyTitle><EmptyDescription>Steps appear here as the agents work on this task.</EmptyDescription></EmptyHeader></Empty>;
  return (
    <Accordion type="multiple">
      {items.map((i, n) => (
        <AccordionItem key={`${i.ts}-${n}`} value={`${i.ts}-${n}`}>
          <AccordionTrigger><Stack direction="row"><Badge variant={variantOf(i)}>{KIND[i.kind].label}</Badge><span>{i.title}</span></Stack></AccordionTrigger>
          <AccordionContent>{i.blob ? <BlobView runId={runId} sha={i.blob} /> : <span>No further detail was recorded for this step.</span>}</AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
}
