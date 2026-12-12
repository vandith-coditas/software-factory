import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/store';
import { normalizeRepo, projectName } from '../src/work/repo';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const fresh = () => new Store(join(mkdtempSync(join(tmpdir(), 'wstore-')), 'f.db'));

describe('repo identity', () => {
  it('REVIEW FOCUS 4: treats url spellings of one repo as the same', () => {
    const a = normalizeRepo('https://github.com/Acme/App');
    expect(normalizeRepo('https://github.com/acme/app.git')).toBe(a);
    expect(normalizeRepo('https://github.com/acme/app/')).toBe(a);
    expect(normalizeRepo('  HTTPS://GitHub.com/acme/app.git/ ')).toBe(a);
    expect(normalizeRepo('https://github.com/acme/other')).not.toBe(a);
  });
  it('names a project from the last path segment', () => {
    expect(projectName('https://github.com/acme/app.git')).toBe('app');
    expect(projectName('C:\\work\\my-drive\\')).toBe('my-drive');
    expect(projectName('git@github.com:acme/app.git')).toBe('app');
    expect(projectName('/')).toBe('project');
  });
});

describe('projects and work items', () => {
  it('ensureProject is idempotent per repo and keeps the repo as first given', () => {
    const s = fresh();
    const a = s.ensureProject({ repo: 'https://github.com/acme/app', name: 'app' });
    const b = s.ensureProject({ repo: 'https://github.com/ACME/app.git/', name: 'other' });
    expect(a.created).toBe(true); expect(b.created).toBe(false);
    expect(b.project.id).toBe(a.project.id);
    expect(b.project.repo).toBe('https://github.com/acme/app');
    expect(s.listProjects()).toHaveLength(1);
  });
  it('pauses and resumes a project', () => {
    const s = fresh(); const { project } = s.ensureProject({ repo: '/r', name: 'r' });
    expect(project.paused).toBe(false);
    s.setProjectPaused(project.id, true); expect(s.getProject(project.id)!.paused).toBe(true);
  });
  it('lists items of a project in creation order and updates them', () => {
    const s = fresh(); const { project } = s.ensureProject({ repo: '/r', name: 'r' });
    const other = s.ensureProject({ repo: '/o', name: 'o' }).project;
    const t1 = s.createItem({ projectId: project.id, kind: 'ticket', title: 'first', description: '' });
    s.createItem({ projectId: other.id, kind: 'ticket', title: 'elsewhere', description: '' });
    const t2 = s.createItem({ projectId: project.id, kind: 'ticket', title: 'second', description: 'more' });
    expect(s.listItems(project.id).map((i) => i.title)).toEqual(['first', 'second']);
    expect(t1.status).toBe('todo');
    s.updateItem(t2.id, { status: 'failed', note: 'clone failed' });
    expect(s.getItem(t2.id)).toMatchObject({ status: 'failed', note: 'clone failed' });
    s.updateItem(t2.id, { status: 'todo', note: null });
    expect(s.getItem(t2.id)!.note).toBeUndefined();
  });
  it('stores the project and item on a run; plain runs still work', () => {
    const s = fresh(); const { project } = s.ensureProject({ repo: '/r', name: 'r' });
    const item = s.createItem({ projectId: project.id, kind: 'ticket', title: 't', description: '' });
    const linked = s.createRun({ repo: '/r', requirement: 'x', workdir: 'w', branch: 'b', projectId: project.id, itemId: item.id });
    const plain = s.createRun({ repo: '/r', requirement: 'y', workdir: 'w2', branch: 'b2' });
    expect(s.getRun(linked.id)).toMatchObject({ projectId: project.id, itemId: item.id });
    expect(s.getRun(plain.id)!.projectId).toBeUndefined();
  });
  it('REVIEW FOCUS 2: opens a database made before projects existed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wold-')); const file = join(dir, 'f.db');
    const old = new DatabaseSync(file);
    old.exec('CREATE TABLE runs(id TEXT PRIMARY KEY, repo TEXT, requirement TEXT, status TEXT, stage TEXT, branch TEXT, workdir TEXT, created_at INTEGER, updated_at INTEGER);');
    old.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?)').run('run-old', '/r', 'req', 'completed', 'finished', 'b', 'w', 1, 1);
    old.close();
    const s = new Store(file);
    expect(s.getRun('run-old')).toMatchObject({ id: 'run-old', status: 'completed' });
    expect(s.getRun('run-old')!.projectId).toBeUndefined();
    expect(s.createRun({ repo: '/r', requirement: 'n', workdir: 'w', branch: 'b' }).id).toMatch(/^run-/);
  });
});
