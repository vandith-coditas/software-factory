import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/store';
import { ArtifactStore } from '../src/store/artifacts';
import { Scheduler, type SchedulerRunner } from '../src/work/scheduler';

class StubRunner implements SchedulerRunner {
  settled: ((id: string) => void)[] = []; live = new Set<string>(); created: any[] = []; failNext: Error | undefined;
  constructor(private store: Store) {}
  onSettled(cb: (id: string) => void) { this.settled.push(cb); }
  isActive(id: string) { return this.live.has(id); }
  async createRun(i: any) {
    if (this.failNext) { const e = this.failNext; this.failNext = undefined; throw e; }
    this.created.push(i);
    return this.store.createRun({ repo: i.repo, requirement: i.requirement, workdir: mkdtempSync(join(tmpdir(), 'wd-')), branch: `b${this.created.length}`, projectId: i.projectId, itemId: i.itemId }).id;
  }
  execute(id: string) { this.live.add(id); this.store.updateRun(id, { status: 'running' }); return new Promise<never>(() => {}); }
  finish(id: string, status: string) { this.store.updateRun(id, { status }); this.live.delete(id); this.settled.forEach((cb) => cb(id)); }
}

let store: Store, artifacts: ArtifactStore, runner: StubRunner, sched: Scheduler, max: number;
const ticket = (projectId: string, title: string, description = '') => store.createItem({ projectId, kind: 'ticket', title, description });
const proj = (repo: string) => store.ensureProject({ repo, name: repo }).project;
const runOf = (itemId: string) => store.getRun(store.getItem(itemId)!.runId!)!;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'wsched-'));
  store = new Store(join(dir, 'f.db')); artifacts = new ArtifactStore(dir); runner = new StubRunner(store); max = 1;
  sched = new Scheduler({ store, artifacts, runner, maxConcurrent: () => max });
});

describe('Scheduler', () => {
  it('starts the oldest todo ticket and builds the requirement from title and description', async () => {
    const p = proj('/r'); const a = ticket(p.id, 'first', 'with details'); ticket(p.id, 'second');
    await sched.tick();
    expect(runner.created).toHaveLength(1);
    expect(runner.created[0]).toMatchObject({ repo: '/r', projectId: p.id, itemId: a.id, requirement: 'first\n\nwith details' });
    expect(runner.created[0].base).toBeUndefined();
    expect(store.getItem(a.id)).toMatchObject({ status: 'active', runId: runOf(a.id).id });
  });
  it('REVIEW FOCUS 1: concurrent ticks start a ticket once', async () => {
    const p = proj('/r'); ticket(p.id, 'only');
    await Promise.all([sched.tick(), sched.tick(), sched.tick()]);
    expect(runner.created).toHaveLength(1);
  });
  it('runs one ticket per project, then the next on top of the previous result', async () => {
    const p = proj('/r'); const a = ticket(p.id, 'a'); const b = ticket(p.id, 'b');
    await sched.tick();
    expect(runner.created).toHaveLength(1);
    const runA = runOf(a.id);
    runner.finish(runA.id, 'completed'); await sched.tick();
    expect(runner.created).toHaveLength(2);
    expect(runner.created[1]).toMatchObject({ itemId: b.id, base: { workdir: runA.workdir, branch: runA.branch } });
  });
  it('treats completed_with_issues as done and keeps going', async () => {
    const p = proj('/r'); const a = ticket(p.id, 'a'); ticket(p.id, 'b');
    await sched.tick(); runner.finish(runOf(a.id).id, 'completed_with_issues'); await sched.tick();
    expect(runner.created).toHaveLength(2);
  });
  it('a blocked ticket stops its project until it is skipped; other projects carry on', async () => {
    max = 5;
    const p = proj('/r'); const q = proj('/q');
    const a = ticket(p.id, 'a'); ticket(p.id, 'b'); ticket(q.id, 'other');
    await sched.tick(); expect(runner.created).toHaveLength(2);
    runner.finish(runOf(a.id).id, 'failed'); await sched.tick();
    expect(runner.created).toHaveLength(2);                       // b waits behind the blocked a
    store.updateItem(a.id, { status: 'cancelled' }); await sched.tick();
    expect(runner.created).toHaveLength(3);
    expect(runner.created[2].base).toBeUndefined();               // nothing done yet to build on
  });
  it('REVIEW FOCUS 2: does not start a second run for a ticket whose run is still executing', async () => {
    const p = proj('/r'); const a = ticket(p.id, 'a'); ticket(p.id, 'b');
    await sched.tick();
    store.updateRun(runOf(a.id).id, { status: 'completed' }); // row says finished, runner still holds it (between passes)
    await sched.tick();
    expect(runner.created).toHaveLength(1);
  });
  it('does not start paused projects, and honours the factory-wide cap', async () => {
    const p = proj('/r'); const q = proj('/q'); ticket(p.id, 'a'); ticket(q.id, 'b');
    store.setProjectPaused(p.id, true);
    await sched.tick(); expect(runner.created.map((c) => c.repo)).toEqual(['/q']);
    store.setProjectPaused(p.id, false); await sched.tick();
    expect(runner.created).toHaveLength(1);                       // cap is 1: /q is still running
    runner.finish(runOf(store.listItems(q.id)[0].id).id, 'completed'); await sched.tick();
    expect(runner.created.map((c) => c.repo)).toEqual(['/q', '/r']);
  });
  it('REVIEW FOCUS 3: a clone failure blocks the ticket with a scrubbed note and does not stop other projects', async () => {
    max = 5;
    const p = proj('/r'); const q = proj('/q'); const a = ticket(p.id, 'a'); ticket(q.id, 'b');
    runner.failNext = new Error('git clone failed: https://user:ghp_abcdefghijklmnop12345678@github.com/x/y');
    await sched.tick();
    expect(store.getItem(a.id)).toMatchObject({ status: 'failed' });
    expect(store.getItem(a.id)!.note).not.toContain('ghp_abcdefghijklmnop');
    expect(runner.created).toHaveLength(1);                        // q still started
    store.updateItem(a.id, { status: 'todo', note: null }); await sched.tick();
    expect(runner.created).toHaveLength(2);                        // retry works
  });
  it('REVIEW FOCUS 3: builds on a fresh clone when the previous workdir is gone or already published to trunk', async () => {
    const p = proj('/r'); const a = ticket(p.id, 'a'); const b = ticket(p.id, 'b'); ticket(p.id, 'c');
    await sched.tick(); const runA = runOf(a.id);
    artifacts.write(runA.id, 'report.json', { publish: { trunkCommit: 'abc', skipped: [] } });
    runner.finish(runA.id, 'completed'); await sched.tick();
    expect(runner.created[1].base).toBeUndefined();                // published: the remote is the base
    const runB = runOf(b.id);
    (await import('node:fs')).rmSync(runB.workdir, { recursive: true, force: true });
    runner.finish(runB.id, 'completed'); await sched.tick();
    expect(runner.created[2].base).toBeUndefined();                // workdir deleted
  });
  it('ignores amendments when picking work', async () => {
    const p = proj('/r'); const a = ticket(p.id, 'a');
    store.createItem({ projectId: p.id, kind: 'amendment', title: 'x', description: '', parentId: a.id });
    await sched.tick();
    expect(runner.created).toHaveLength(1);
  });
  it('starts again when a run settles, without anyone calling tick', async () => {
    const p = proj('/r'); const a = ticket(p.id, 'a'); ticket(p.id, 'b');
    await sched.tick(); runner.finish(runOf(a.id).id, 'completed');
    await sched.tick();                                            // flush the chain the settle hook started
    expect(runner.created).toHaveLength(2);
  });
});
