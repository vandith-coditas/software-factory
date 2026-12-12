import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { FakeBackend } from '../src/llm/fake';
import { projectBoardFor } from '../src/board/service';

let f: ReturnType<typeof createFactory>;
beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'tboard-'));
  f = createFactory({ stateDir: join(root, 'state'), configDir: join(root, 'cfg'), backend: new FakeBackend(), sleep: async () => {}, env: {} });
});

describe('projectBoardFor', () => {
  it('lists the queue in order, cards for runs with the ticket title and amendment count, and blocked tickets apart', () => {
    const { project } = f.store.ensureProject({ repo: '/r', name: 'r' });
    const mk = (title: string) => f.store.createItem({ projectId: project.id, kind: 'ticket', title, description: '' });
    const done = mk('add description field'); const blocked = mk('colour tweak'); mk('next one'); mk('and another');
    const runOf = (item: any, status: string) => {
      const run = f.store.createRun({ repo: '/r', requirement: `${item.title}\n\nlong text`, workdir: 'w', branch: 'b', projectId: project.id, itemId: item.id });
      f.store.updateItem(item.id, { status: 'active', runId: run.id }); f.store.updateRun(run.id, { status }); return run;
    };
    runOf(done, 'completed'); runOf(blocked, 'failed');
    f.store.createItem({ projectId: project.id, kind: 'amendment', title: 'extra', description: '', parentId: done.id });

    const b = projectBoardFor(f, project.id)!;
    expect(b.queue.map((t) => t.title)).toEqual(['next one', 'and another']);
    expect(b.blocked.map((t) => t.title)).toEqual(['colour tweak']);
    const doneCard = b.cards.find((c) => c.ticketId === done.id)!;
    expect(doneCard).toMatchObject({ title: 'add description field', amendments: 1, ticketStatus: 'done' });
    expect(b.cards.find((c) => c.ticketId === blocked.id)).toMatchObject({ ticketStatus: 'blocked', needsAttention: true });
    expect(b.project.counts).toMatchObject({ todo: 2, done: 1, blocked: 1 });
  });
  it('only includes runs of this project', () => {
    const a = f.store.ensureProject({ repo: '/a', name: 'a' }).project; const b = f.store.ensureProject({ repo: '/b', name: 'b' }).project;
    const ia = f.store.createItem({ projectId: a.id, kind: 'ticket', title: 'in a', description: '' });
    const run = f.store.createRun({ repo: '/a', requirement: 'in a', workdir: 'w', branch: 'b', projectId: a.id, itemId: ia.id });
    f.store.updateItem(ia.id, { status: 'active', runId: run.id });
    f.store.createRun({ repo: '/x', requirement: 'unfiled', workdir: 'w', branch: 'b' });
    expect(projectBoardFor(f, a.id)!.cards).toHaveLength(1);
    expect(projectBoardFor(f, b.id)!.cards).toHaveLength(0);
  });
  it('is undefined for an unknown project', () => { expect(projectBoardFor(f, 'nope')).toBeUndefined(); });
});
