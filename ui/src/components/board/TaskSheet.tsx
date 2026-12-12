import { Badge, Button, DescriptionItem, DescriptionList, PageState, Sheet, SheetBody, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, Stack } from '@coditas-ai/sunset-ui';
import { useTaskDetail } from '../../api/hooks';
import { AGENT_LABEL, fmtCost, fmtDuration, fmtTokens, phaseText, phaseVariant, taskLabel } from '../../lib/boardDerive';
import { Transcript } from '../trace/Transcript';
import { ActivityFeed } from './ActivityFeed';

const heading = { fontFamily: 'var(--sunset-font-heading), sans-serif', fontWeight: 600 } as const;
const pre = { margin: 0, whiteSpace: 'pre-wrap', overflowX: 'auto', fontFamily: 'var(--sunset-font-geist-mono), monospace', fontSize: 12 } as const;

/** The ticket panel: everything about one task, from its description to every step the factory took on it. */
export function TaskSheet({ runId, taskId, onClose }: { runId: string; taskId: string | null; onClose: () => void }) {
  const q = useTaskDetail(runId, taskId);
  const d = q.data;
  return (
    <Sheet open={Boolean(taskId)} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" size="xl">
        <SheetHeader>
          <SheetTitle>{taskId ? taskLabel(taskId) : ''}{d ? `: ${d.card.title}` : ''}</SheetTitle>
          <SheetDescription>{d ? phaseText(d.card) : 'Loading'}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          {q.isPending && <PageState state="loading" title="Loading task" />}
          {q.isError && <PageState state="error" title="Could not load this task" description={(q.error as Error).message}><Button variant="secondary" size="small" onClick={() => q.refetch()}>Try again</Button></PageState>}
          {d && (
            <Stack>
              <DescriptionList>
                <DescriptionItem label="Status"><Badge variant={phaseVariant(d.card)}>{phaseText(d.card)}</Badge></DescriptionItem>
                <DescriptionItem label="Agent">{AGENT_LABEL[d.card.agent]}</DescriptionItem>
                <DescriptionItem label="Attempt">{Math.max(d.card.attempt, 0)} of {d.card.maxAttempts}</DescriptionItem>
                <DescriptionItem label="Tokens">{fmtTokens(d.card.tokens.input)} in · {fmtTokens(d.card.tokens.output)} out · {d.card.tokens.calls} calls</DescriptionItem>
                <DescriptionItem label="Cost">{fmtCost(d.card.costUsd)}</DescriptionItem>
                {d.card.startedAt && <DescriptionItem label="Time">{fmtDuration(((d.card.endedAt ?? Date.now()) - d.card.startedAt) / 1000)}</DescriptionItem>}
                {d.card.commit && <DescriptionItem label="Commit">{d.card.commit.slice(0, 8)}</DescriptionItem>}
                {d.card.tests && <DescriptionItem label="Tests">{d.card.tests.passed} passed, {d.card.tests.failed} failed</DescriptionItem>}
              </DescriptionList>

              <DescriptionList layout="stacked">
                <DescriptionItem label="What to build">{d.task.description}</DescriptionItem>
                {d.task.acceptance && <DescriptionItem label="Done when">{d.task.acceptance}</DescriptionItem>}
                {d.task.files && d.task.files.length > 0 && <DescriptionItem label="Files">{d.task.files.join(', ')}</DescriptionItem>}
                {d.task.test && <DescriptionItem label="Test">{d.task.test}</DescriptionItem>}
                {d.card.note && <DescriptionItem label="Note">{d.card.note}</DescriptionItem>}
              </DescriptionList>

              {d.verify?.steps && d.verify.steps.length > 0 && (
                <Stack>
                  <span style={heading}>Verification</span>
                  {d.verify.steps.map((s) => (
                    <Stack key={s.name}>
                      <div><Badge variant={s.ok ? 'success' : 'destructive'}>{s.ok ? 'passed' : 'failed'}</Badge> {s.name}</div>
                      {!s.ok && s.output && <pre style={pre}>{s.output.slice(0, 600)}</pre>}
                    </Stack>
                  ))}
                </Stack>
              )}

              <span style={heading}>What the agents did</span>
              <Transcript runId={runId} taskId={d.card.id} />

              <span style={heading}>Activity on this task</span>
              <ActivityFeed events={d.events} scoped />
            </Stack>
          )}
        </SheetBody>
        <SheetFooter><SheetClose><Button variant="secondary">Close</Button></SheetClose></SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
