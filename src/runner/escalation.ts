import type { ConfigService } from '../config/service';
import type { EventBus } from '../events/bus';
import type { Store } from '../store/store';

/** A task that later finished no longer needs a person. Close its open task_failure notes (and those of the task it was a retry of), and say why. Returns how many were closed. */
export function resolveCompleted(store: Store, runId: string, doneTaskIds: string[]): number {
  const done = new Set(doneTaskIds.map((id) => id.replace(/-fix\d+$/, '')));
  let n = 0;
  for (const esc of store.listEscalations(runId)) {
    if (esc.status !== 'open' || esc.kind !== 'task_failure' || !done.has(esc.taskId)) continue;
    store.answerEscalation(esc.id, 'Resolved automatically: the task was completed on a later attempt.'); n++;
  }
  return n;
}

export class Escalations {
  constructor(private store: Store, private bus: EventBus, private config: ConfigService) {}

  raise(runId: string, e: { taskId: string; kind: string; reason: string }): { raised: boolean; id?: number } {
    const cap = this.config.get().limits.maxEscalationsPerRun;
    if (this.store.listEscalations(runId).length >= cap) {
      this.bus.emit(runId, 'escalation.suppressed', { ...e, cap });
      return { raised: false };
    }
    const id = this.store.addEscalation(runId, e);
    this.bus.emit(runId, 'escalation.raised', { id, ...e });
    return { raised: true, id };
  }

  answer(id: number, runId: string, answer: string): void {
    this.store.answerEscalation(id, answer);
    this.store.addHumanInput(runId, 'escalation_answer', `escalation ${id}`);
    this.bus.emit(runId, 'human_input', { kind: 'escalation_answer', escalationId: id });
    const row = this.store.listEscalations(runId).find((e) => e.id === id);
    this.bus.emit(runId, 'handoff', { from: 'user', to: 'builder', kind: 'escalation-answer', summary: answer.slice(0, 200), taskId: row?.taskId, parentId: null });
  }
}
