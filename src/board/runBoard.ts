import type { EventRow } from '../store/store';
import { costOf } from './cost';
import { stationOf } from './events';
import type { AgentName, BoardInput, Column, Phase, RunBoard, Station, TaskCard, TokenCount } from './types';

export type { BoardInput, RunBoard, TaskCard } from './types';

const lastOf = (evs: EventRow[], type: string): EventRow | undefined => { for (let i = evs.length - 1; i >= 0; i--) if (evs[i].type === type) return evs[i]; return undefined; };
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function columnFor(phase: Phase, blocked: boolean): Column {
  if (blocked || phase === 'failed') return 'blocked';
  if (phase === 'queued') return 'backlog';
  if (phase === 'verifying') return 'verify';
  if (phase === 'done') return 'done';
  return 'build';
}

export function buildRunBoard(i: BoardInput): RunBoard {
  const { run, plan, events, meter, escalations, pricing, now } = i;
  const openEsc = escalations.filter((e) => e.status === 'open');
  const tasks: TaskCard[] = (plan?.tasks ?? []).map((t) => {
    const mine = events.filter((e) => e.data.taskId === t.id);
    const labelled = events.filter((e) => e.type === 'llm.rate_limited' && e.data.label === `build.${t.id}`);
    const phaseEv = lastOf(mine, 'task.phase');
    let phase: Phase = t.status === 'done' ? 'done' : t.status === 'failed' || t.status === 'parked' ? 'failed'
      : ((phaseEv?.data.phase as Phase | undefined) ?? (t.status === 'running' ? 'building' : 'queued'));
    let waitSec: number | undefined;
    if (phase !== 'done' && phase !== 'failed') {
      const rl = labelled[labelled.length - 1];
      if (rl && (!phaseEv || rl.ts > phaseEv.ts)) {
        const waitMs = num(rl.data.waitMs) || 10000;
        if (rl.ts + waitMs + 3000 > now) { phase = 'waiting_rate_limit'; waitSec = Math.max(1, Math.ceil((rl.ts + waitMs - now) / 1000)); }
      }
    }
    const blocked = (openEsc.some((e) => e.taskId === t.id) && t.status !== 'running' && t.status !== 'done') || t.status === 'failed' || t.status === 'parked';
    const agent: AgentName = (phase === 'done' || phase === 'failed' ? 'builder' : (phaseEv?.data.agent as AgentName | undefined)) ?? (phase === 'queued' ? 'manager' : phase === 'verifying' ? 'tester' : 'builder');
    const verifyEv = lastOf(mine.filter((e) => e.type === 'verify.result' || e.type === 'task.done'), 'verify.result') ?? lastOf(mine, 'task.done');
    const rows = meter.filter((m) => m.label === `build.${t.id}`);
    const tokens: TokenCount = { input: rows.reduce((s, m) => s + m.inputTokens, 0), output: rows.reduce((s, m) => s + m.outputTokens, 0), calls: rows.reduce((s, m) => s + m.calls, 0) };
    const last = mine.filter((e) => ['agent.step', 'task.phase', 'verify.result'].includes(e.type)).pop();
    const lastText = last && (last.type === 'agent.step' ? String(last.data.summary) : last.type === 'task.phase' ? String(last.data.phase) : `verify ${last.data.passed ? 'passed' : 'failed'}`);
    const tests = (verifyEv?.data.tests as { passed: number; failed: number } | undefined);
    const doneEv = lastOf(mine, 'task.done');
    return {
      id: t.id, title: t.title, column: columnFor(phase, blocked), phase, agent,
      attempt: num(lastOf(mine, 'task.attempt')?.data.attempt), maxAttempts: i.maxAttempts,
      tests, commit: (t as any).commit ?? (doneEv?.data.commit as string | undefined), note: (t as any).note,
      tokens, costUsd: rows.reduce((s, m) => s + costOf(pricing, m.provider, m.model, m.inputTokens, m.outputTokens), 0),
      startedAt: mine.find((e) => e.type === 'task.started')?.ts, endedAt: [...mine].reverse().find((e) => e.type === 'task.done' || e.type === 'task.failed')?.ts,
      lastEvent: last && lastText ? { ts: last.ts, text: lastText } : undefined, waitSec,
    };
  });

  const latestTests = new Map<string, { passed: number; failed: number }>();
  for (const e of events) if ((e.type === 'verify.result' || e.type === 'task.done') && e.data.tests) latestTests.set(String(e.data.taskId), e.data.tests as any);
  const tests = { passed: 0, failed: 0 };
  for (const v of latestTests.values()) { tests.passed += num(v.passed); tests.failed += num(v.failed); }

  const station: Station = (lastOf(events, 'station.changed')?.data.station as Station | undefined) ?? stationOf(run.stage);
  const terminal = run.status !== 'running' && run.status !== 'queued';
  let stuckOn: string | undefined;
  if (openEsc[0]) stuckOn = `task ${openEsc[0].taskId}: ${openEsc[0].reason}`;
  else { const f = tasks.find((c) => c.column === 'blocked'); if (f) stuckOn = `task ${f.id} failed: ${f.note ?? 'see activity'}`; }
  if (!stuckOn) { const w = tasks.find((c) => c.phase === 'waiting_rate_limit' && (c.waitSec ?? 0) > 30); if (w) stuckOn = `rate limit, ${w.waitSec}s`; }

  const tokens = { input: meter.reduce((s, m) => s + m.inputTokens, 0), output: meter.reduce((s, m) => s + m.outputTokens, 0), calls: meter.reduce((s, m) => s + m.calls, 0) };
  return {
    run: { id: run.id, requirement: run.requirement, status: run.status, station, elapsedSec: Math.round(((terminal ? run.updatedAt : now) - run.createdAt) / 1000), stuckOn },
    totals: { tasksDone: tasks.filter((t) => t.column === 'done').length, tasksTotal: tasks.length, tests, commits: tasks.filter((t) => t.commit).length, tokens, costUsd: meter.reduce((s, m) => s + costOf(pricing, m.provider, m.model, m.inputTokens, m.outputTokens), 0) },
    tasks, escalations: openEsc.length,
  };
}
