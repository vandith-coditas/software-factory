import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Grid, GridItem, Page, PageHeader, PageState, Section, StatCard, Table, Tabs, TabsContent, TabsList, TabsTrigger, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@coditas-ai/sunset-ui';
import { ArrowLeftIcon, CoinsIcon, GearIcon, ListChecksIcon, PulseIcon, UserIcon } from '@phosphor-icons/react';
import { useLive, useRuns, useWorkspaceBoard } from '../api/hooks';
import { LiveBadge } from '../components/board/LiveBadge';
import { WorkspaceColumns } from '../components/board/WorkspaceColumns';
import { fmtTokens } from '../lib/boardDerive';
import { statusVariant } from '../lib/derive';

export default function RunsPage() {
  const runs = useRuns();
  const board = useWorkspaceBoard();
  const live = useLive('/api/stream', [['workspace'], ['runs']]);
  const w = board.data;
  return (
    <Page>
      <PageHeader
        title="Software Factory"
        description="Every run, from requirement to deployed, tested and reviewed code."
        actions={<>
          <LiveBadge state={live} />
          <Button variant="secondary" href="/settings"><GearIcon weight="duotone" />Settings</Button>
          <Button variant="secondary" href="/"><ArrowLeftIcon />Projects</Button>
        </>}
      >
        <Grid>
          <GridItem span={6} spanMd={3}><StatCard icon={<PulseIcon weight="duotone" />} value={w ? String(w.stats.active) : '-'} label="Runs active" /></GridItem>
          <GridItem span={6} spanMd={3}><StatCard icon={<ListChecksIcon weight="duotone" />} value={w ? String(w.stats.tasksDone) : '-'} label="Tasks done" /></GridItem>
          <GridItem span={6} spanMd={3}><StatCard icon={<CoinsIcon weight="duotone" />} value={w ? fmtTokens(w.stats.tokens) : '-'} label="Tokens" /></GridItem>
          <GridItem span={6} spanMd={3}><StatCard icon={<UserIcon weight="duotone" />} value={w ? String(w.stats.humanInputs) : '-'} label="Human inputs" /></GridItem>
        </Grid>
      </PageHeader>
      <Section>
        {runs.isPending && <PageState state="loading" title="Loading runs" />}
        {runs.isError && <PageState state="error" title="Could not load runs" description={(runs.error as Error).message}><Button variant="secondary" size="small" onClick={() => runs.refetch()}>Try again</Button></PageState>}
        {runs.data && (
          <Tabs defaultValue="board">
            <TabsList variant="line">
              <TabsTrigger value="board" count={runs.data.length}>Board</TabsTrigger>
              <TabsTrigger value="list">List</TabsTrigger>
            </TabsList>
            <TabsContent value="board">
              {board.isPending ? <PageState state="loading" title="Loading board" /> : w && w.runs.length > 0 ? <WorkspaceColumns runs={w.runs} /> : <Card><CardContent>No runs yet. Add a repo and create a ticket.</CardContent></Card>}
            </TabsContent>
            <TabsContent value="list">
          <Card>
            <CardHeader><CardTitle>Runs</CardTitle></CardHeader>
            <CardContent>
              {runs.data.length === 0 ? 'No runs yet. Add a repo and create a ticket.' : (
                <Table>
                  <TableHeader><TableRow><TableHead>Run</TableHead><TableHead>Requirement</TableHead><TableHead>Status</TableHead><TableHead>Stage</TableHead><TableHead>Started</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {runs.data.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell><Button variant="link" href={`/runs/${r.id}`}>{r.id}</Button></TableCell>
                        <TableCell>{r.requirement.length > 80 ? `${r.requirement.slice(0, 80)}…` : r.requirement}</TableCell>
                        <TableCell><Badge variant={statusVariant(r.status)}>{r.status.replace(/_/g, ' ')}</Badge></TableCell>
                        <TableCell>{r.stage}</TableCell>
                        <TableCell>{new Date(r.createdAt).toLocaleString()}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
            </TabsContent>
          </Tabs>
        )}
      </Section>
    </Page>
  );
}
