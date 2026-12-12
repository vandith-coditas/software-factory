import type { Plan, Task } from '../schemas';
import { orderTasks } from './plan';

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');

/** True when two file lists could touch the same file: same path, or one is a folder holding the other. An empty list could touch anything. */
export function filesOverlap(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return true;
  return a.some((x) => b.some((y) => {
    const p = norm(x); const q = norm(y);
    return p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`);
  }));
}

/**
 * The tasks to start now: runnable ones (pending, every dependency done) in plan order, whose files do not overlap
 * each other, at most `max`. `serialOnly` tasks (ones that already failed to merge in parallel) only ever run alone.
 * With `max` of 1 this is the single next runnable task.
 */
/** A failed dependency does not block its dependents: they still run (a failure is raised as a ticket), so one stuck task cannot stop the rest of the feature. */
export function pickBatch(plan: Plan, max: number, serialOnly: ReadonlySet<string> = new Set()): Task[] {
  const status = new Map(plan.tasks.map((t) => [t.id, t.status]));
  const runnable = orderTasks(plan).filter((t) => t.status === 'pending' && t.dependsOn.every((d) => status.get(d) === 'done' || status.get(d) === 'failed'));
  if (max <= 1) return runnable.slice(0, 1);
  const batch: Task[] = [];
  for (const t of runnable) {
    if (serialOnly.has(t.id)) { if (!batch.length) return [t]; continue; }
    if (batch.every((b) => !filesOverlap(b.files, t.files))) batch.push(t);
    if (batch.length >= max) break;
  }
  return batch;
}
