import { Fragment, useMemo, useState } from 'react';
import { Badge, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Stack, Timeline, TimelineGroup, TimelineItem, ToggleGroup, ToggleGroupItem } from '@coditas-ai/sunset-ui';
import { CheckCircleIcon, FlagIcon, GitCommitIcon, FlaskIcon, HammerIcon, HourglassIcon, InfoIcon, MagnifyingGlassIcon, PencilSimpleLineIcon, PulseIcon, TerminalWindowIcon, UserIcon, WarningCircleIcon, XCircleIcon } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import type { FactoryEvent } from '../../api/types';
import { feedEntries, fmtDuration, plural, type FeedChip, type FeedEntry } from '../../lib/boardDerive';

const MAX = 150;

const STATION_LABEL: Record<string, string> = {
  discover: 'Discover', spec: 'Specification', plan: 'Planning', build: 'Build', test: 'Test', review: 'Review', deploy: 'Deploy', publish: 'Publish', done: 'Done',
};
const stationLabel = (s: string) => STATION_LABEL[s] ?? s.charAt(0).toUpperCase() + s.slice(1);

function iconFor(e: FeedEntry): ReactNode {
  if (e.kind === 'step') {
    if (/^(wrote|edited)$/.test(e.title)) return <PencilSimpleLineIcon weight="duotone" />;
    if (/^ran$/.test(e.title)) return <TerminalWindowIcon weight="duotone" />;
    return <MagnifyingGlassIcon weight="duotone" />;
  }
  switch (e.kind) {
    case 'phase':
      if (/^verifying/.test(e.title)) return <FlaskIcon weight="duotone" />;
      if (/^committing/.test(e.title)) return <GitCommitIcon weight="duotone" />;
      return <HammerIcon weight="duotone" />;
    case 'verify': return e.tone === 'destructive' ? <XCircleIcon weight="duotone" /> : <FlaskIcon weight="duotone" />;
    case 'station': return <FlagIcon weight="duotone" />;
    case 'wait': return <HourglassIcon weight="duotone" />;
    case 'fail': return <WarningCircleIcon weight="duotone" />;
    case 'done': return <CheckCircleIcon weight="duotone" />;
    case 'human': return <UserIcon weight="duotone" />;
    default: return <InfoIcon weight="duotone" />;
  }
}

const clock = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const MUTED = 'var(--sunset-muted-foreground)';

/** A file path or command: the one place monospace earns its keep. */
function Target({ text }: { text: string }) {
  return (
    <code style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12, wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}>{text}</code>
  );
}

function Chip({ chip }: { chip: FeedChip }) {
  return <Badge variant={chip.tone ?? 'secondary'}>{chip.text}</Badge>;
}

/** The meta line under a title: target, detail, task and badges, only what exists. */
function meta(e: FeedEntry, scoped: boolean): ReactNode {
  const hasAny = e.target || e.detail || e.chips.length || (!scoped && e.taskId);
  if (!hasAny) return undefined;
  return (
    <Stack gap={2}>
      {e.target && <Target text={e.target} />}
      {e.detail && <span style={{ color: MUTED, overflowWrap: 'anywhere' }}>{e.detail}</span>}
      {(e.chips.length > 0 || (!scoped && e.taskId)) && (
        <Stack direction="row" gap={2} wrap>
          {!scoped && e.taskId && <Badge variant="violet">{e.taskId}</Badge>}
          {e.chips.map((c, i) => <Chip key={i} chip={c} />)}
        </Stack>
      )}
    </Stack>
  );
}

interface Group { station: string; entries: FeedEntry[] }

/** Consecutive entries in the same station, newest group first. */
function groupByStation(entries: FeedEntry[]): Group[] {
  const groups: Group[] = [];
  for (const e of entries) {
    const last = groups[groups.length - 1];
    if (last && last.station === e.station) last.entries.push(e);
    else groups.push({ station: e.station, entries: [e] });
  }
  return groups;
}

function groupLabel(g: Group): string {
  const ts = g.entries.map((e) => e.ts);
  const sec = Math.round((Math.max(...ts) - Math.min(...ts)) / 1000);
  const steps = g.entries.filter((e) => e.kind === 'step').length;
  const parts = [stationLabel(g.station)];
  if (sec > 0) parts.push(fmtDuration(sec));
  if (steps > 0) parts.push(plural(steps, 'step'));
  else parts.push(plural(g.entries.length, 'event'));
  return parts.join(' · ');
}

/** Everything the factory does, grouped by station, newest first, like a coding agent's transcript. */
export function ActivityFeed({ events, scoped = false }: { events: FactoryEvent[]; /** true when the events already belong to one task */ scoped?: boolean }) {
  const [level, setLevel] = useState<'all' | 'milestones'>('all');
  const { groups, total, shown, summary } = useMemo(() => {
    // Station changes are carried by the group headings, so they are not repeated as rows.
    const all = feedEntries(events, level).filter((e) => e.kind !== 'station').reverse();
    const visible = all.slice(0, MAX);
    const everything = feedEntries(events, 'all');
    return {
      groups: groupByStation(visible),
      total: all.length,
      shown: visible.length,
      summary: {
        done: everything.filter((e) => e.kind === 'done' && e.tone === 'success' && /^completed task/.test(e.title)).length,
        failed: everything.filter((e) => e.kind === 'fail' && e.tone === 'destructive').length,
        steps: everything.filter((e) => e.kind === 'step').length,
        waits: everything.filter((e) => e.kind === 'wait').length,
      },
    };
  }, [events, level]);

  return (
    <Stack>
      <Stack direction="row" justify="between" align="center" wrap>
        <Stack direction="row" gap={2} align="center" wrap>
          <span><PulseIcon weight="duotone" /> {plural(total, 'entry').replace('entrys', 'entries')}</span>
          {summary.done > 0 && <Badge variant="success">{plural(summary.done, 'task')} done</Badge>}
          {summary.failed > 0 && <Badge variant="destructive">{summary.failed} failed</Badge>}
          {summary.steps > 0 && <Badge variant="secondary">{plural(summary.steps, 'step')}</Badge>}
          {summary.waits > 0 && <Badge variant="warning">{plural(summary.waits, 'wait')}</Badge>}
        </Stack>
        <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={level} onValueChange={(v: string) => v && setLevel(v as 'all' | 'milestones')} aria-label="Detail level">
          <ToggleGroupItem value="all">Every step</ToggleGroupItem>
          <ToggleGroupItem value="milestones">Milestones</ToggleGroupItem>
        </ToggleGroup>
      </Stack>
      {total === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><PulseIcon weight="duotone" /></EmptyMedia>
            <EmptyTitle>Nothing yet</EmptyTitle>
            <EmptyDescription>Steps appear here the moment the factory takes them.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Timeline variant="log">
          {groups.map((g, gi) => (
            <Fragment key={`${g.station}-${gi}-${g.entries[0]!.id}`}>
              <TimelineGroup label={groupLabel(g)}>
                {g.entries.map((e) => (
                  <TimelineItem key={e.id} icon={iconFor(e)} actor={e.actor} title={e.title} time={clock(e.ts)}>
                    {meta(e, scoped)}
                  </TimelineItem>
                ))}
              </TimelineGroup>
            </Fragment>
          ))}
        </Timeline>
      )}
      {total > shown && <span style={{ color: MUTED, fontSize: 13, fontFamily: 'var(--sunset-font-inter), sans-serif' }}>Showing the latest {shown} of {total}.</span>}
    </Stack>
  );
}
