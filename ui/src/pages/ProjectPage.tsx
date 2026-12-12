import { useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { Badge, Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator, Button, Card, CardContent, CardHeader, CardTitle, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Page, PageHeader, PageState, Section, Stack, toast } from '@coditas-ai/sunset-ui';
import { KanbanIcon, KeyIcon, PauseIcon, PlayIcon, PlusIcon } from '@phosphor-icons/react';
import { api, useApiMutation, useLive, useProjectBoard } from '../api/hooks';
import { LiveBadge } from '../components/board/LiveBadge';
import { TicketBoard } from '../components/board/TicketBoard';
import { CreateTicketDialog } from '../components/CreateTicketDialog';
import { EnvDialog } from '../components/EnvDialog';
import { canAmend, groupTickets } from '../lib/ticketDerive';

const muted = { color: 'var(--sunset-muted-foreground)', fontSize: 13, fontFamily: 'var(--sunset-font-inter), sans-serif' } as const;

export default function ProjectPage() {
  const { id = '' } = useParams();
  const board = useProjectBoard(id);
  const live = useLive('/api/stream', [['project-board', id], ['project', id], ['projects']]);
  const [open, setOpen] = useState(false);
  const [envOpen, setEnvOpen] = useState(false);
  const keys = [['project-board', id], ['projects']];
  const pause = useApiMutation((paused: boolean) => api.patch(`/api/projects/${id}`, { paused }), keys);
  const retry = useApiMutation((t: string) => api.post(`/api/tickets/${t}/retry`), keys);
  const skip = useApiMutation((t: string) => api.post(`/api/tickets/${t}/skip`), keys);
  const onError = { onError: (e: unknown) => toast.error((e as Error).message) };
  const groups = useMemo(() => (board.data ? groupTickets(board.data) : null), [board.data]);

  if (board.isPending) return <Page><PageState state="loading" title="Loading project" /></Page>;
  if (board.isError || !board.data || !groups) return <Page><PageState state="error" title="Could not load project" description={(board.error as Error | null)?.message}><Button variant="secondary" href="/">Back to projects</Button></PageState></Page>;
  const b = board.data; const p = b.project;
  const amendable = canAmend(p.counts);
  const noTickets = Object.values(groups).every((g) => g.length === 0);
  return (
    <Page>
      <Section>
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem><BreadcrumbLink href="/">Projects</BreadcrumbLink></BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem><BreadcrumbPage>{p.name}</BreadcrumbPage></BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </Section>
      <PageHeader
        title={p.name}
        description={`${p.repo} · tickets run one at a time, in order`}
        actions={<>
          <LiveBadge state={live} />
          <Button variant="secondary" loading={pause.isPending} onClick={() => pause.mutate(!p.paused, onError)}>
            {p.paused ? <><PlayIcon weight="duotone" />Resume queue</> : <><PauseIcon weight="duotone" />Pause queue</>}
          </Button>
          <Button variant="secondary" onClick={() => setEnvOpen(true)}><KeyIcon weight="duotone" />Environment</Button>
          <Button onClick={() => setOpen(true)}><PlusIcon />Create ticket</Button>
        </>}
      />
      <Section>
        <Stack>
          {p.paused && <Badge variant="warning">Queue paused: no new ticket will start</Badge>}
          {noTickets ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon"><KanbanIcon weight="duotone" /></EmptyMedia>
                <EmptyTitle>No tickets yet</EmptyTitle>
                <EmptyDescription>Describe what you want built. The factory plans it, builds it task by task, tests it and reviews it.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent><Button onClick={() => setOpen(true)}><PlusIcon />Create ticket</Button></EmptyContent>
            </Empty>
          ) : (
            <TicketBoard groups={groups} busy={retry.isPending || skip.isPending} onRetry={(t) => retry.mutate(t, onError)} onSkip={(t) => skip.mutate(t, onError)} />
          )}
          {p.envKeys.length === 0 && (
            <Card>
              <CardHeader><CardTitle>Environment</CardTitle></CardHeader>
              <CardContent collapse={false}><div style={muted}>No environment set. Apps that need a database or secrets cannot be started or fully tested. Use Environment to paste a .env file.</div></CardContent>
            </Card>
          )}
        </Stack>
      </Section>
      <CreateTicketDialog projectId={id} canAmend={amendable} open={open} onOpenChange={setOpen} />
      <EnvDialog projectId={id} open={envOpen} onOpenChange={setEnvOpen} />
    </Page>
  );
}
