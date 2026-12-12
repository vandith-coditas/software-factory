import { Badge, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Grid, GridItem, Stack } from '@coditas-ai/sunset-ui';
import { KanbanIcon } from '@phosphor-icons/react';
import type { TaskCard } from '../../api/types';
import { COLUMNS, groupTasks } from '../../lib/boardDerive';
import { TaskCardView } from './TaskCardView';

const heading = { fontFamily: 'var(--sunset-font-heading), sans-serif', fontWeight: 600 } as const;
const muted = { color: 'var(--sunset-muted-foreground)', fontSize: 13, fontFamily: 'var(--sunset-font-inter), sans-serif' } as const;

export function RunBoardColumns({ tasks, onOpen }: { tasks: TaskCard[]; onOpen: (id: string) => void }) {
  if (tasks.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon"><KanbanIcon weight="duotone" /></EmptyMedia>
          <EmptyTitle>Planning</EmptyTitle>
          <EmptyDescription>The board fills once the plan is ready.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const groups = groupTasks(tasks);
  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ minWidth: 1100 }}>
        <Grid columns={5}>
          {COLUMNS.map((col) => (
            <GridItem key={col.key} span={1}>
              <Stack>
                <Stack direction="row" justify="between" align="center">
                  <span style={heading}>{col.title}</span><Badge variant="secondary">{groups[col.key].length}</Badge>
                </Stack>
                {groups[col.key].length === 0 ? <span style={muted}>Nothing here</span> : groups[col.key].map((t) => <TaskCardView key={t.id} card={t} onOpen={onOpen} />)}
              </Stack>
            </GridItem>
          ))}
        </Grid>
      </div>
    </div>
  );
}
