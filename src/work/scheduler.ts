import { existsSync } from 'node:fs';
import type { ArtifactStore } from '../store/artifacts';
import type { ItemRow, ProjectRow, RunRow, Store } from '../store/store';
import { scrub } from '../util/scrub';
import { itemStatus, type ItemView } from './status';

export interface SchedulerRunner {
  createRun(i: { repo: string; requirement: string; projectId?: string; itemId?: string; base?: { workdir: string; branch: string } }): Promise<string>;
  execute(runId: string): Promise<unknown>;
  onSettled(cb: (runId: string) => void): void;
  isActive(runId: string): boolean;
}
export interface SchedulerDeps { store: Store; artifacts: ArtifactStore; runner: SchedulerRunner; maxConcurrent: () => number }
interface Entry { item: ItemRow; run?: RunRow; view: ItemView }

/**
 * The only thing that starts tickets. One ticket per project at a time, oldest first; a blocked ticket holds its
 * project until a person retries or skips it. Ticks are chained so two events can never start the same ticket.
 */
export class Scheduler {
  private chain: Promise<void> = Promise.resolve();
  constructor(private d: SchedulerDeps) { d.runner.onSettled(() => { void this.tick(); }); }

  tick(): Promise<void> {
    this.chain = this.chain.then(() => this.pass()).catch(() => { /* one bad pass must not stop later ticks */ });
    return this.chain;
  }

  private entries(p: ProjectRow): Entry[] {
    return this.d.store.listItems(p.id).filter((i) => i.kind === 'ticket').map((item) => {
      const run = item.runId ? this.d.store.getRun(item.runId) : undefined;
      return { item, run, view: itemStatus(item, run, item.runId ? this.d.runner.isActive(item.runId) : false) };
    });
  }

  private async pass(): Promise<void> {
    const state = this.d.store.listProjects().map((p) => ({ p, e: this.entries(p) }));
    let active = state.filter((s) => s.e.some((x) => x.view === 'in_progress')).length;
    for (const { p, e } of state) {
      if (p.paused || e.some((x) => x.view === 'in_progress' || x.view === 'blocked')) continue;
      const next = e.find((x) => x.view === 'todo');
      if (!next) continue;
      if (active >= this.d.maxConcurrent()) break;
      if (await this.start(p, next.item, e)) active++;
    }
  }

  /** The newest finished ticket's workdir, unless it is gone or its work already reached trunk (then the remote is the base). */
  private baseFor(e: Entry[]): { workdir: string; branch: string } | undefined {
    const run = [...e].reverse().find((x) => x.view === 'done' && x.run)?.run;
    if (!run || !existsSync(run.workdir)) return undefined;
    const report = this.d.artifacts.readRaw(run.id, 'report.json') as { publish?: { trunkCommit?: string } } | undefined;
    return report?.publish?.trunkCommit ? undefined : { workdir: run.workdir, branch: run.branch };
  }

  private async start(p: ProjectRow, item: ItemRow, e: Entry[]): Promise<boolean> {
    const requirement = item.description.trim() ? `${item.title}\n\n${item.description.trim()}` : item.title;
    try {
      const runId = await this.d.runner.createRun({ repo: p.repo, requirement, projectId: p.id, itemId: item.id, base: this.baseFor(e) });
      this.d.store.updateItem(item.id, { status: 'active', runId });
      void this.d.runner.execute(runId).catch(() => { /* the failure is recorded on the run; the ticket shows as blocked */ });
      return true;
    } catch (err) {
      this.d.store.updateItem(item.id, { status: 'failed', note: scrub((err as Error).message).slice(0, 300) });
      return false;
    }
  }
}
