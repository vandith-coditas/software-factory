import { Badge, Grid, GridItem, Stack } from '@coditas-ai/sunset-ui';
import type { RunCardData, WorkspaceColumn } from '../../api/types';
import { groupRuns, workspaceColumns } from '../../lib/boardDerive';
import { RunCard } from './RunCard';

const heading = { fontFamily: 'var(--sunset-font-heading), sans-serif', fontWeight: 600 } as const;
const muted = { color: 'var(--sunset-muted-foreground)', fontSize: 13, fontFamily: 'var(--sunset-font-inter), sans-serif' } as const;

const titleOf = (k: WorkspaceColumn) => workspaceColumns.find((c) => c.key === k)!.title;

function Lane({ k, runs }: { k: WorkspaceColumn; runs: RunCardData[] }) {
  return (
    <Stack>
      <Stack direction="row" gap={2} align="center">
        <span style={heading}>{titleOf(k)}</span><Badge variant={k === 'attention' ? 'destructive' : 'secondary'}>{runs.length}</Badge>
      </Stack>
      <Grid columns={k === 'attention' ? 3 : 1}>
        {runs.map((r) => <GridItem key={r.id} span={1}><RunCard run={r} /></GridItem>)}
      </Grid>
    </Stack>
  );
}

/** Needs-attention runs come first and full width. Only stages that hold a run get a column; the rest are listed as a quiet line. */
export function WorkspaceColumns({ runs }: { runs: RunCardData[] }) {
  const groups = groupRuns(runs);
  const stages = workspaceColumns.map((c) => c.key).filter((k) => k !== 'attention');
  const filled = stages.filter((k) => groups[k].length > 0);
  const empty = stages.filter((k) => groups[k].length === 0);
  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ minWidth: 640 }}>
        <Stack>
          {groups.attention.length > 0 && <Lane k="attention" runs={groups.attention} />}
          {filled.length > 0 && (
            <Grid columns={3}>
              {filled.map((k) => <GridItem key={k} span={1}><Lane k={k} runs={groups[k]} /></GridItem>)}
            </Grid>
          )}
          {empty.length > 0 && <span style={muted}>Nothing in: {empty.map(titleOf).join(', ')}</span>}
        </Stack>
      </div>
    </div>
  );
}
