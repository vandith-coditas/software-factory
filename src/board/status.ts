import type { RunBoard } from './types';

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** The slide-20 status block, generated from run data only. */
export function renderStatus(b: RunBoard, team: string, now: Date): string {
  const { tasksDone, tasksTotal, tests, commits, costUsd } = b.totals;
  const finished = tasksTotal > 0 && tasksDone >= tasksTotal;
  const active = b.tasks.find((t) => t.column === 'build' || t.column === 'verify');
  const index = finished ? tasksTotal : Math.min(tasksDone + 1, Math.max(tasksTotal, 1));
  const blocked = b.tasks.find((t) => t.column === 'blocked');
  const label = finished ? 'done' : active ? active.title : blocked ? blocked.title : tasksTotal === 0 ? 'planning' : 'queued';
  return [
    `# status · team ${team} · ${hhmm(now)}`,
    `task:     ${tasksTotal === 0 ? 0 : index} of ${tasksTotal} · ${label}`,
    `station:  ${b.run.station}`,
    `tests:    ${tests.passed} of ${tests.passed + tests.failed} passing`,
    `commits:  ${commits} so far`,
    `cost:     $${costUsd.toFixed(2)} so far`,
    `stuck on: ${b.run.stuckOn ?? 'nothing'}`,
  ].join('\n');
}
