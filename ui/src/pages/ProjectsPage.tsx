import { useState } from 'react';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Grid, GridItem, Page, PageHeader, PageState, Section, Stack } from '@coditas-ai/sunset-ui';
import { GearIcon, PlusIcon, StackIcon } from '@phosphor-icons/react';
import { useProjects } from '../api/hooks';
import { AddRepoDialog } from '../components/AddRepoDialog';

const muted = { color: 'var(--sunset-muted-foreground)', fontSize: 13, fontFamily: 'var(--sunset-font-inter), sans-serif' } as const;

export default function ProjectsPage() {
  const projects = useProjects();
  const [open, setOpen] = useState(false);
  return (
    <Page>
      <PageHeader
        title="Software Factory"
        description="Add a repository, create tickets, and the factory builds them one at a time."
        actions={<>
          <Button variant="secondary" href="/runs"><StackIcon weight="duotone" />All runs</Button>
          <Button variant="secondary" href="/settings"><GearIcon weight="duotone" />Settings</Button>
          <Button onClick={() => setOpen(true)}><PlusIcon />Add repo</Button>
        </>}
      />
      <Section>
        {projects.isPending && <PageState state="loading" title="Loading projects" />}
        {projects.isError && <PageState state="error" title="Could not load projects" description={(projects.error as Error).message}><Button variant="secondary" size="small" onClick={() => projects.refetch()}>Try again</Button></PageState>}
        {projects.data && projects.data.length === 0 && <Card><CardContent>No repositories yet. Add one with Add repo, then create your first ticket.</CardContent></Card>}
        {projects.data && projects.data.length > 0 && (
          <Grid>
            {projects.data.map((p) => (
              <GridItem key={p.id} span={12} spanMd={6}>
                <Card>
                  <CardHeader><CardTitle>{p.name}</CardTitle></CardHeader>
                  <CardContent collapse={false}>
                    <Stack>
                      <div style={muted}>{p.repo}</div>
                      <Stack direction="row" gap={2} wrap>
                        <Badge variant="secondary">{p.counts.todo} to do</Badge>
                        <Badge variant="info">{p.counts.in_progress} in progress</Badge>
                        <Badge variant="success">{p.counts.done} done</Badge>
                        {p.counts.blocked > 0 && <Badge variant="destructive">{p.counts.blocked} blocked</Badge>}
                        {p.paused && <Badge variant="warning">paused</Badge>}
                      </Stack>
                      {p.current && <div style={muted}>Now: {p.current.title}</div>}
                      <div><Button variant="link" href={`/projects/${p.id}`}>Open</Button></div>
                    </Stack>
                  </CardContent>
                </Card>
              </GridItem>
            ))}
          </Grid>
        )}
      </Section>
      <AddRepoDialog open={open} onOpenChange={setOpen} />
    </Page>
  );
}
