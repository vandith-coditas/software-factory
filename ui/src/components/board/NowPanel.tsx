import { Badge, Card, CardContent, Progress, Stack, ThinkingLine } from '@coditas-ai/sunset-ui';
import type { RunBoard } from '../../api/types';
import { currentAction, fmtDuration } from '../../lib/boardDerive';
import { statusVariant } from '../../lib/derive';
import { StationStrip } from './StationStrip';

/** What the factory is doing right now, how far along the run is, and which station it is at. Counts live in the stat cards above. */
export function NowPanel({ board }: { board: RunBoard }) {
  const a = currentAction(board);
  const { tasksDone, tasksTotal } = board.totals;
  const pct = tasksTotal ? (tasksDone / tasksTotal) * 100 : 0;
  const done = board.run.status === 'completed' || board.run.status === 'completed_with_issues';
  const paused = board.run.status === 'interrupted';
  const failing = !a.working && !done && !paused;
  const tone = failing ? 'destructive' : paused ? 'warning' : a.working ? 'info' : 'success';
  return (
    <Card tone={tone}>
      <CardContent collapse={false}>
        <Stack>
          <Stack direction="row" justify="between" align="center" wrap>
            <div aria-live="polite">
              {a.working ? <ThinkingLine key={a.text} lines={[a.text]} /> : <span style={{ fontFamily: 'var(--sunset-font-heading), sans-serif', fontWeight: 600 }}>{a.text}</span>}
            </div>
            <Stack direction="row" gap={2} align="center">
              <Badge variant={statusVariant(board.run.status)}>{board.run.status.replace(/_/g, ' ')}</Badge>
              <Badge variant="secondary">{fmtDuration(board.run.elapsedSec)}</Badge>
            </Stack>
          </Stack>
          <Progress value={pct} tone={tone} aria-label={`${tasksDone} of ${tasksTotal} tasks done`} />
          <StationStrip board={board} />
        </Stack>
      </CardContent>
    </Card>
  );
}
