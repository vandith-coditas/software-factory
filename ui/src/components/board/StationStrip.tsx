import { Step, Stepper } from '@coditas-ai/sunset-ui';
import type { RunBoard } from '../../api/types';
import { STATION_ORDER, stepperStates } from '../../lib/boardDerive';

const LABEL: Record<string, string> = { discover: 'Discover', spec: 'Spec', plan: 'Plan', build: 'Build', test: 'Test', review: 'Review', deploy: 'Deploy', publish: 'Publish' };

/** The factory line: every station, where the run is, and where it stopped if it did. */
export function StationStrip({ board }: { board: RunBoard }) {
  const states = stepperStates(board.run.station, board.run.status);
  return (
    <Stepper compact>
      {STATION_ORDER.map((s) => {
        const st = states[s];
        const caption = s === 'build' && board.totals.tasksTotal ? `${board.totals.tasksDone}/${board.totals.tasksTotal} tasks` : s === 'test' && board.totals.tests.passed + board.totals.tests.failed ? `${board.totals.tests.passed}/${board.totals.tests.passed + board.totals.tests.failed} passing` : undefined;
        return <Step key={s} label={LABEL[s]} caption={caption} status={st === 'stopped' ? 'current' : st} tone={st === 'stopped' ? 'destructive' : undefined} />;
      })}
    </Stepper>
  );
}
