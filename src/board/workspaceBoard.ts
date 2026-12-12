import type { RunBoard, RunCardData, Station, WorkspaceBoard, WorkspaceColumn } from './types';

const BY_STATION: Record<Station, WorkspaceColumn> = { discover: 'discover', spec: 'spec', plan: 'plan', build: 'build', test: 'verify_review', review: 'verify_review', deploy: 'deploy', publish: 'deploy', done: 'done' };
// A run that finished with issues is done, not stuck: it says what is left on its card, and asks nothing of the person.
const BAD = new Set(['failed', 'blocked', 'interrupted']);

/** One line for a finished-with-issues card: what the review left open and what could not be checked. */
export function describeIssues(r: { tickets: number; notVerified: string[] }): string | undefined {
  const parts = [r.tickets > 0 ? `${r.tickets} open issue${r.tickets === 1 ? '' : 's'}` : '', r.notVerified.length > 0 ? `${r.notVerified.length} check${r.notVerified.length === 1 ? '' : 's'} not verified` : ''].filter(Boolean);
  return parts.length ? `Finished with ${parts.join(' and ')}` : undefined;
}

export function buildWorkspaceBoard(boards: RunBoard[], humanInputs: number): WorkspaceBoard {
  const runs: RunCardData[] = boards.map((b) => {
    const cur = b.tasks.find((t) => t.column === 'build' || t.column === 'verify');
    const stuckIsReal = Boolean(b.run.stuckOn) && !b.run.stuckOn!.startsWith('rate limit');
    const needsAttention = BAD.has(b.run.status) || b.escalations > 0 || stuckIsReal;
    return {
      id: b.run.id, requirement: b.run.requirement, status: b.run.status, station: b.run.station,
      column: needsAttention ? 'attention' : BY_STATION[b.run.station],
      tasksDone: b.totals.tasksDone, tasksTotal: b.totals.tasksTotal, currentTask: cur?.title, currentAgent: cur?.agent,
      tokens: b.totals.tokens.input + b.totals.tokens.output, elapsedSec: b.run.elapsedSec, needsAttention, stuckOn: b.run.stuckOn, openEscalations: b.escalations,
    };
  });
  return { runs, stats: { active: boards.filter((b) => b.run.status === 'running').length, tasksDone: runs.reduce((s, r) => s + r.tasksDone, 0), tokens: runs.reduce((s, r) => s + r.tokens, 0), humanInputs } };
}
