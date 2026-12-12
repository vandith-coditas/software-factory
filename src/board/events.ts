import type { EventBus } from '../events/bus';
import type { AgentName, Phase, Station } from './types';

export function emitPhase(bus: EventBus, runId: string, taskId: string, phase: Phase, attempt: number, agent: AgentName): void {
  bus.emit(runId, 'task.phase', { taskId, phase, attempt, agent });
}

const STATIONS: Record<string, Station> = { discover: 'discover', spec: 'spec', plan: 'plan', build: 'build', feedback: 'build', verify: 'test', review: 'review', deploy: 'deploy', publish: 'publish', finished: 'done' };
export const stationOf = (stage: string): Station => STATIONS[stage] ?? 'build';

export function summariseTool(name: string, args: any): string {
  const clip = (s: string) => (s.length > 100 ? `${s.slice(0, 97)}...` : s);
  const path = String(args?.path ?? '');
  switch (name) {
    case 'write_file': return clip(`wrote ${path}`);
    case 'edit_file': return clip(`edited ${path}`);
    case 'read_file': return clip(`read ${path}`);
    case 'list_dir': return clip(`listed ${path || '.'}`);
    case 'grep': return clip(`searched for ${String(args?.pattern ?? '')}`);
    case 'read_skill_doc': return clip(`read design doc ${String(args?.name ?? '') || '(list)'}`);
    case 'run_command': return clip(`ran ${String(args?.command ?? '')}`);
    default: return clip(`${name} ${path}`.trim());
  }
}
