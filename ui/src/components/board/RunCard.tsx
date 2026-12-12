import { Avatar, AvatarFallback, Badge, Button, Card, CardContent, CardHeader, CardTitle, Progress, Stack } from '@coditas-ai/sunset-ui';
import type { RunCardData } from '../../api/types';
import { AGENT_LABEL, STAGE_LABEL, agentInitials, fmtDuration, fmtTokens, stuckLabel, truncate } from '../../lib/boardDerive';
import { statusVariant } from '../../lib/derive';

const muted = { color: 'var(--sunset-muted-foreground)', fontSize: 13, fontFamily: 'var(--sunset-font-inter), sans-serif' } as const;

export function RunCard({ run }: { run: RunCardData }) {
  const pct = run.tasksTotal ? (run.tasksDone / run.tasksTotal) * 100 : 0;
  const tone = run.needsAttention ? 'destructive' : run.status === 'running' ? 'info' : run.status === 'completed' ? 'success' : undefined;
  return (
    <Card size="sm" tone={tone}>
      <CardHeader><CardTitle>{truncate(run.title ?? run.requirement, 70)}</CardTitle></CardHeader>
      <CardContent collapse={false}>
        <Stack>
          <Progress value={pct} tone={run.needsAttention ? 'destructive' : 'info'} aria-label="Tasks done" />
          <div style={muted}>{run.tasksDone} of {run.tasksTotal} tasks done</div>
          {run.currentTask && run.currentAgent && (
            <Stack direction="row" align="center" gap={2}>
              <Avatar size="sm"><AvatarFallback>{agentInitials(run.currentAgent)}</AvatarFallback></Avatar>
              <span style={muted}>{AGENT_LABEL[run.currentAgent]}: {truncate(run.currentTask, 40)}</span>
            </Stack>
          )}
          <Stack direction="row" gap={2} wrap align="center">
            <Badge variant={statusVariant(run.status)}>{run.status === 'running' ? STAGE_LABEL[run.station] : run.status.replace(/_/g, ' ')}</Badge>
            {run.openEscalations > 0 && <Badge variant="warning">{run.openEscalations} needs you</Badge>}
            {(run.amendments ?? 0) > 0 && <Badge variant="secondary">{run.amendments} amendment{run.amendments === 1 ? '' : 's'}</Badge>}
          </Stack>
          {run.issues && <div style={muted}>{run.issues}</div>}
          {run.stuckOn && <div style={muted}>{stuckLabel(truncate(run.stuckOn, 70))}</div>}
          <div style={muted}>{fmtTokens(run.tokens)} tokens · {fmtDuration(run.elapsedSec)}</div>
          <div><Button variant="link" href={`/runs/${run.id}`}>View tasks</Button></div>
        </Stack>
      </CardContent>
    </Card>
  );
}
