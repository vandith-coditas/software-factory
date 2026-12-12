import { useState } from 'react';
import { Handoffs } from '../components/trace/Handoffs';
import { TracePanel } from '../components/trace/TracePanel';
import { useParams } from 'react-router';
import { Alert, AlertAction, AlertDescription, AlertTitle, Badge, Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator, Button, Card, CardContent, CardHeader, CardTitle, Grid, GridItem, Page, PageHeader, PageState, Section, Stack, StatCard, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tabs, TabsContent, TabsList, TabsTrigger, toast } from '@coditas-ai/sunset-ui';
import { ChatCenteredTextIcon, CoinsIcon, FlaskIcon, ListChecksIcon, PlayIcon, UserIcon } from '@phosphor-icons/react';
import { api, useApiMutation, useEventStream, useLive, useProject, useRun, useRunBoard, useRunStatus } from '../api/hooks';
import type { Escalation } from '../api/types';
import { CreateTicketDialog } from '../components/CreateTicketDialog';
import { EscalationDialog } from '../components/EscalationDialog';
import { ActivityFeed } from '../components/board/ActivityFeed';
import { LiveBadge } from '../components/board/LiveBadge';
import { NowPanel } from '../components/board/NowPanel';
import { RunBoardColumns } from '../components/board/RunBoardColumns';
import { StatusBlock } from '../components/board/StatusBlock';
import { TaskSheet } from '../components/board/TaskSheet';
import { useMemo } from 'react';
import { feedEntries, fmtCost, fmtTokens, isActive, reviewFixSummary, splitTasks, stuckLabel, taskLabel, truncate } from '../lib/boardDerive';

export default function RunPage() {
  const { id = '' } = useParams();
  const q = useRun(id);
  const events = useEventStream(id);
  const [changeOpen, setChangeOpen] = useState(false);
  const [answering, setAnswering] = useState<Escalation | null>(null);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const feedCount = useMemo(() => feedEntries(events, 'all').length, [events]);
  const board = useRunBoard(id);
  const status = useRunStatus(id);
  const live = useLive(`/api/runs/${id}/stream`, [['board', id], ['status', id], ['run', id]]);
  const project = useProject(q.data?.run.projectId ?? '');
  const resume = useApiMutation(() => api.post(`/api/runs/${id}/resume`), [['run', id]]);

  if (q.isPending) return <Page><PageState state="loading" title="Loading run" /></Page>;
  if (q.isError) return <Page><PageState state="error" title="Could not load this run" description={(q.error as Error).message}><Button variant="secondary" size="small" onClick={() => q.refetch()}>Try again</Button></PageState></Page>;

  const d = q.data;
  const b = board.data;
  const { reviewFixes } = splitTasks(b?.tasks ?? []);
  const projectName = project.data?.project.name ?? 'Project';
  const canResume = ['interrupted', 'failed', 'blocked', 'completed_with_issues'].includes(d.run.status);

  return (
    <Page>
      <Section>
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem><BreadcrumbLink href="/">Projects</BreadcrumbLink></BreadcrumbItem>
            <BreadcrumbSeparator />
            {d.run.projectId
              ? <BreadcrumbItem><BreadcrumbLink href={`/projects/${d.run.projectId}`}>{projectName}</BreadcrumbLink></BreadcrumbItem>
              : <BreadcrumbItem><BreadcrumbLink href="/runs">Runs</BreadcrumbLink></BreadcrumbItem>}
            <BreadcrumbSeparator />
            <BreadcrumbItem><BreadcrumbPage>{truncate(d.run.requirement, 50)}</BreadcrumbPage></BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </Section>
      <PageHeader
        title={truncate(d.run.requirement, 90)}
        description={`Ticket build · ${d.run.status.replace(/_/g, ' ')}`}
        actions={<>
          <LiveBadge state={live} />
          {canResume && <Button variant="secondary" loading={resume.isPending} onClick={() => resume.mutate(undefined, { onError: (e) => toast.error((e as Error).message) })}><PlayIcon weight="duotone" />Resume</Button>}
          {d.run.projectId && <Button onClick={() => setChangeOpen(true)}><ChatCenteredTextIcon weight="duotone" />Amend ticket</Button>}
        </>}
      >
        <Grid>
          <GridItem span={6} spanMd={3}><StatCard icon={<ListChecksIcon weight="duotone" />} value={b ? `${b.totals.tasksDone}/${b.totals.tasksTotal}` : '-'} label="Tasks done" description={b?.run.stuckOn ? stuckLabel(b.run.stuckOn) : 'nothing blocking'} /></GridItem>
          <GridItem span={6} spanMd={3}><StatCard icon={<FlaskIcon weight="duotone" />} value={b ? String(b.totals.tests.passed) : '-'} label="Tests passing" description={b ? `${b.totals.tests.failed} failing` : ''} /></GridItem>
          <GridItem span={6} spanMd={3}><StatCard icon={<CoinsIcon weight="duotone" />} value={b ? fmtTokens(b.totals.tokens.input + b.totals.tokens.output) : '-'} label="Tokens" description={b ? `${b.totals.tokens.calls} calls · ${fmtCost(b.totals.costUsd)}` : ''} /></GridItem>
          <GridItem span={6} spanMd={3}><StatCard icon={<UserIcon weight="duotone" />} value={String(d.humanInputs.length)} label="Human inputs" description={`${d.escalations.filter((e) => e.status === 'open').length} open escalations`} /></GridItem>
        </Grid>
      </PageHeader>

      {d.escalations.filter((e) => e.status === 'open').map((e) => (
        <Section key={e.id}>
          <Alert variant="warning">
            <AlertTitle>Needs you: {taskLabel(e.taskId)}</AlertTitle>
            <AlertDescription>{e.reason}</AlertDescription>
            <AlertAction><Button size="small" variant="secondary" onClick={() => setAnswering(e)}>Answer</Button></AlertAction>
          </Alert>
        </Section>
      ))}

      {board.isError && <Section><Alert variant="destructive"><AlertTitle>Board unavailable</AlertTitle><AlertDescription>{(board.error as Error).message}</AlertDescription></Alert></Section>}
      {b && (
        <>
          <Section><NowPanel board={b} /></Section>
        </>
      )}

      <Section>
        <Tabs defaultValue="board">
          <TabsList variant="line">
            <TabsTrigger value="board" count={b?.tasks.length ?? 0}>Tasks</TabsTrigger>
            <TabsTrigger value="activity" count={feedCount}>Activity</TabsTrigger>
            <TabsTrigger value="status">Summary</TabsTrigger>
            <TabsTrigger value="governance">Inputs</TabsTrigger>
            <TabsTrigger value="report">Review</TabsTrigger>
            <TabsTrigger value="handoffs">Handoffs</TabsTrigger>
            <TabsTrigger value="trace">Trace</TabsTrigger>
          </TabsList>

          <TabsContent value="board">
            {board.isPending ? <PageState state="loading" title="Loading board" /> : b ? <Stack>
              {reviewFixes.length > 0 && <span>Includes {reviewFixes.length} review fixes · {reviewFixSummary(reviewFixes)}</span>}
              <RunBoardColumns tasks={b.tasks} onOpen={setOpenTask} />
            </Stack> : null}
          </TabsContent>

          <TabsContent value="activity">
            <Card><CardContent collapse={false}><ActivityFeed events={events} /></CardContent></Card>
          </TabsContent>

          <TabsContent value="status">
            <StatusBlock text={status.data} loading={status.isPending} />
          </TabsContent>

          <TabsContent value="governance">
            <Stack>
              <Card>
                <CardHeader><CardTitle>Assumptions</CardTitle></CardHeader>
                <CardContent>
                  {d.assumptions.length === 0 ? 'None. Every decision was resolved from the repo or the docs.' : (
                    <Table><TableHeader><TableRow><TableHead>Assumed</TableHead><TableHead>Why</TableHead><TableHead>Alternative</TableHead><TableHead>How to reverse</TableHead></TableRow></TableHeader>
                      <TableBody>{d.assumptions.map((a, i) => <TableRow key={i}><TableCell>{a.what}</TableCell><TableCell>{a.why}</TableCell><TableCell>{a.alternative}</TableCell><TableCell>{a.reverse}</TableCell></TableRow>)}</TableBody></Table>
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>Escalations</CardTitle></CardHeader>
                <CardContent>
                  {d.escalations.length === 0 ? 'None.' : (
                    <Table><TableHeader><TableRow><TableHead>Task</TableHead><TableHead>Reason</TableHead><TableHead>Status</TableHead><TableHead /></TableRow></TableHeader>
                      <TableBody>{d.escalations.map((e) => (
                        <TableRow key={e.id}><TableCell>{taskLabel(e.taskId)}</TableCell><TableCell>{e.reason}</TableCell>
                          <TableCell><Badge variant={e.status === 'open' ? 'warning' : 'success'}>{e.status}</Badge></TableCell>
                          <TableCell>{e.status === 'open' && <Button size="small" variant="secondary" onClick={() => setAnswering(e)}>Answer</Button>}</TableCell></TableRow>
                      ))}</TableBody></Table>
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>Human inputs</CardTitle></CardHeader>
                <CardContent>
                  {d.humanInputs.length === 0 ? 'None: this run has been fully autonomous.' : (
                    <Table><TableHeader><TableRow><TableHead>When</TableHead><TableHead>Kind</TableHead><TableHead>Detail</TableHead></TableRow></TableHeader>
                      <TableBody>{d.humanInputs.map((h, i) => <TableRow key={i}><TableCell>{new Date(h.ts).toLocaleTimeString()}</TableCell><TableCell>{h.kind.replace(/_/g, ' ')}</TableCell><TableCell>{h.detail}</TableCell></TableRow>)}</TableBody></Table>
                  )}
                </CardContent>
              </Card>
            </Stack>
          </TabsContent>

          <TabsContent value="handoffs"><Handoffs runId={id} /></TabsContent>
          <TabsContent value="trace"><TracePanel runId={id} /></TabsContent>

          <TabsContent value="report">
            <Stack>
              {d.report && (
                <Alert variant={d.report.status === 'completed' ? 'success' : 'warning'}>
                  <AlertTitle>{d.report.status.replace(/_/g, ' ')}</AlertTitle>
                  <AlertDescription>{d.report.tasksDone}/{d.report.tasksTotal} tasks, {d.report.tests.passed} tests passed, {d.report.tests.failed} failed, {d.report.tickets} issues, {d.report.elapsedSec}s.{d.report.notVerified.length ? ` Not verified: ${d.report.notVerified.join('; ')}` : ''}</AlertDescription>
                </Alert>
              )}
              <Card>
                <CardHeader><CardTitle>Gates</CardTitle></CardHeader>
                <CardContent>
                  {!d.review ? 'Review has not run yet.' : (
                    <Table><TableHeader><TableRow><TableHead>Gate</TableHead><TableHead>Result</TableHead><TableHead>Detail</TableHead></TableRow></TableHeader>
                      <TableBody>{d.review.gates.map((g) => <TableRow key={g.name}><TableCell>{g.name}</TableCell><TableCell><Badge variant={g.passed ? 'success' : g.blocking ? 'destructive' : 'warning'}>{g.passed ? (g.verified ? 'passed' : 'not verified') : 'failed'}</Badge></TableCell><TableCell>{g.detail}</TableCell></TableRow>)}</TableBody></Table>
                  )}
                </CardContent>
              </Card>
              {d.review && d.review.findings.length > 0 && (
                <Card>
                  <CardHeader><CardTitle>Review findings</CardTitle></CardHeader>
                  <CardContent>
                    <Table><TableHeader><TableRow><TableHead>Kind</TableHead><TableHead>Severity</TableHead><TableHead>File</TableHead><TableHead>Finding</TableHead></TableRow></TableHeader>
                      <TableBody>{d.review.findings.map((f, i) => <TableRow key={i}><TableCell>{f.kind}</TableCell><TableCell><Badge variant={f.severity === 'blocker' ? 'destructive' : f.severity === 'warn' ? 'warning' : 'secondary'}>{f.severity}</Badge></TableCell><TableCell>{f.file ?? ''}</TableCell><TableCell>{f.message}</TableCell></TableRow>)}</TableBody></Table>
                  </CardContent>
                </Card>
              )}
              {d.report?.publish && (
                <Alert variant={d.report.publish.tag ? 'success' : 'info'}>
                  <AlertTitle>Publish</AlertTitle>
                  <AlertDescription>
                    {d.report.publish.branch ? `Branch ${d.report.publish.branch} pushed. ` : ''}
                    {d.report.publish.trunkCommit ? `Trunk is now at ${d.report.publish.trunkCommit.slice(0, 8)}. ` : ''}
                    {d.report.publish.pr && <><a href={d.report.publish.pr.url} target="_blank" rel="noreferrer">Pull request #{d.report.publish.pr.number}</a>{d.report.publish.pr.state === 'merged' ? ' merged. ' : d.report.publish.pr.state === 'auto_merge' ? ' will merge itself when its checks pass. ' : ' is open and needs a person. '}</>}
                    {d.report.publish.tag ? `Tagged ${d.report.publish.tag}. ` : ''}
                    {d.report.publish.skipped.length ? `Skipped: ${d.report.publish.skipped.join('; ')}` : ''}
                  </AlertDescription>
                </Alert>
              )}
              {d.deploy && <Alert variant={d.deploy.ok ? (d.deploy.verified ? 'success' : 'info') : 'destructive'}><AlertTitle>Deploy</AlertTitle><AlertDescription>{d.deploy.detail}</AlertDescription></Alert>}
            </Stack>
          </TabsContent>
        </Tabs>
      </Section>
      <TaskSheet runId={id} taskId={openTask} onClose={() => setOpenTask(null)} />
      {d.run.projectId && <CreateTicketDialog projectId={d.run.projectId} canAmend defaultAmend open={changeOpen} onOpenChange={setChangeOpen} />}
      <EscalationDialog runId={id} escalation={answering} onClose={() => setAnswering(null)} />
    </Page>
  );
}
