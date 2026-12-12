import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commitAll, git, headSha } from '../src/tools/git';
import { addWorktree, integrateSquash, removeWorktree } from '../src/tools/worktree';
import { Mutex } from '../src/util/mutex';

let root: string, main: string;
const w = (cwd: string, f: string, c: string) => { mkdirSync(join(cwd, f, '..'), { recursive: true }); writeFileSync(join(cwd, f), c); };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'wt-')); main = join(root, 'main'); mkdirSync(main);
  await git(main, ['init', '-q', '-b', 'main']);
  w(main, 'a.txt', 'a\n'); w(main, '.gitignore', 'node_modules\n');
  w(main, 'node_modules/dep/index.js', 'module.exports = 1;');
  await commitAll(main, 'init');
});

describe('worktrees', () => {
  it('creates a checkout on a new branch at the base commit, with node_modules linked in', async () => {
    const base = await headSha(main); const dir = join(root, 'wt', 't1');
    await addWorktree(main, dir, 'factory-task/x/t1', base);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('a\n');
    expect(await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('factory-task/x/t1');
    expect(readFileSync(join(dir, 'node_modules/dep/index.js'), 'utf8')).toContain('module.exports');
    await removeWorktree(main, dir, 'factory-task/x/t1');
  });

  it('REVIEW FOCUS 2: the linked node_modules is never committed, even when the repo does not ignore it', async () => {
    w(main, '.gitignore', ''); await commitAll(main, 'stop ignoring node_modules'); // node_modules is now untracked-not-ignored in main
    await git(main, ['rm', '-r', '--cached', '-q', '--ignore-unmatch', 'node_modules']); await git(main, ['commit', '-q', '-m', 'untrack node_modules']);
    const dir = join(root, 'wt', 't1'); await addWorktree(main, dir, 'factory-task/x/t1', await headSha(main));
    w(dir, 'b.txt', 'b\n');
    await commitAll(dir, 'task');
    expect((await git(dir, ['ls-tree', '-r', '--name-only', 'HEAD'])).split('\n')).not.toContain('node_modules');
    expect(await git(dir, ['ls-tree', '-r', '--name-only', 'HEAD'])).not.toMatch(/node_modules/);
    await removeWorktree(main, dir, 'factory-task/x/t1');
  });

  it('REVIEW FOCUS 1: removing a worktree leaves the main node_modules intact and deletes the branch and folder', async () => {
    const dir = join(root, 'wt', 't1'); await addWorktree(main, dir, 'factory-task/x/t1', await headSha(main));
    await removeWorktree(main, dir, 'factory-task/x/t1');
    expect(readFileSync(join(main, 'node_modules/dep/index.js'), 'utf8')).toContain('module.exports'); // the real folder survived
    expect(existsSync(dir)).toBe(false);
    expect(await git(main, ['branch', '--list', 'factory-task/x/t1'])).toBe('');
  });

  it('removing something that is not there does not throw', async () => {
    await expect(removeWorktree(main, join(root, 'wt', 'nope'), 'factory-task/x/nope')).resolves.toBeUndefined();
  });

  it('two worktrees can build side by side without seeing each other\'s files', async () => {
    const base = await headSha(main);
    const d1 = join(root, 'wt', 't1'); const d2 = join(root, 'wt', 't2');
    await addWorktree(main, d1, 'factory-task/x/t1', base); await addWorktree(main, d2, 'factory-task/x/t2', base);
    w(d1, 'one.txt', '1'); w(d2, 'two.txt', '2');
    expect(existsSync(join(d1, 'two.txt'))).toBe(false);
    await removeWorktree(main, d1, 'factory-task/x/t1'); await removeWorktree(main, d2, 'factory-task/x/t2');
  });
});

describe('integrateSquash', () => {
  it('lands a task branch as one commit with the given message', async () => {
    const dir = join(root, 'wt', 't1'); await addWorktree(main, dir, 'factory-task/x/t1', await headSha(main));
    w(dir, 'one.txt', '1'); await commitAll(dir, 'wip 1'); w(dir, 'one.txt', '11'); await commitAll(dir, 'wip 2');
    const r = await integrateSquash(main, 'factory-task/x/t1', 'feat(factory): one [t1]');
    expect(r.ok).toBe(true);
    expect(readFileSync(join(main, 'one.txt'), 'utf8')).toBe('11');
    expect(await git(main, ['log', '-1', '--format=%s'])).toBe('feat(factory): one [t1]');
    expect(await git(main, ['rev-list', '--count', 'HEAD'])).toBe('2'); // init + one squashed commit
    await removeWorktree(main, dir, 'factory-task/x/t1');
  });

  it('integrates two non-overlapping tasks one after the other', async () => {
    const base = await headSha(main);
    const d1 = join(root, 'wt', 't1'); const d2 = join(root, 'wt', 't2');
    await addWorktree(main, d1, 'factory-task/x/t1', base); await addWorktree(main, d2, 'factory-task/x/t2', base);
    w(d1, 'one.txt', '1'); await commitAll(d1, 'one'); w(d2, 'two.txt', '2'); await commitAll(d2, 'two');
    expect((await integrateSquash(main, 'factory-task/x/t1', 'one')).ok).toBe(true);
    expect((await integrateSquash(main, 'factory-task/x/t2', 'two')).ok).toBe(true);
    expect(existsSync(join(main, 'one.txt')) && existsSync(join(main, 'two.txt'))).toBe(true);
    await removeWorktree(main, d1, 'factory-task/x/t1'); await removeWorktree(main, d2, 'factory-task/x/t2');
  });

  it('REVIEW FOCUS 3: a conflict reports failure and leaves main exactly as it was, clean', async () => {
    const base = await headSha(main);
    const d1 = join(root, 'wt', 't1'); const d2 = join(root, 'wt', 't2');
    await addWorktree(main, d1, 'factory-task/x/t1', base); await addWorktree(main, d2, 'factory-task/x/t2', base);
    w(d1, 'a.txt', 'from one\n'); await commitAll(d1, 'one'); w(d2, 'a.txt', 'from two\n'); await commitAll(d2, 'two');
    expect((await integrateSquash(main, 'factory-task/x/t1', 'one')).ok).toBe(true);
    const after = await headSha(main);
    const r = await integrateSquash(main, 'factory-task/x/t2', 'two');
    expect(r.ok).toBe(false);
    expect(await headSha(main)).toBe(after);
    expect(await git(main, ['status', '--porcelain'])).toBe('');
    expect(readFileSync(join(main, 'a.txt'), 'utf8')).toBe('from one\n');
    await removeWorktree(main, d1, 'factory-task/x/t1'); await removeWorktree(main, d2, 'factory-task/x/t2');
  });

  it('a branch with no changes integrates to commit null', async () => {
    const dir = join(root, 'wt', 't1'); await addWorktree(main, dir, 'factory-task/x/t1', await headSha(main));
    expect(await integrateSquash(main, 'factory-task/x/t1', 'nothing')).toEqual({ ok: true, commit: null });
    await removeWorktree(main, dir, 'factory-task/x/t1');
  });
});

describe('Mutex', () => {
  it('runs one function at a time, in order, and keeps going after a failure', async () => {
    const m = new Mutex(); const log: string[] = [];
    const slow = (n: string, ms: number, fail = false) => m.run(async () => { log.push(`start ${n}`); await new Promise((r) => setTimeout(r, ms)); log.push(`end ${n}`); if (fail) throw new Error(n); return n; });
    const results = await Promise.allSettled([slow('a', 30), slow('b', 5, true), slow('c', 5)]);
    expect(log).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  });
});

describe('generated, git-ignored folders', () => {
  it('are copied into the worktree (a Prisma client), stay ignored, and are not committed', async () => {
    w(main, '.gitignore', 'node_modules\nsrc/generated/\ndist/\n');
    await commitAll(main, 'ignore generated');
    w(main, 'src/generated/prisma/client.js', 'exports.PrismaClient = class {};');
    w(main, 'dist/out.js', 'built');
    const dir = join(root, 'wt-gen');
    await addWorktree(main, dir, 'factory-task/gen', await headSha(main));
    expect(readFileSync(join(dir, 'src/generated/prisma/client.js'), 'utf8')).toContain('PrismaClient');
    expect(existsSync(join(dir, 'dist'))).toBe(false); // build output is not copied
    w(dir, 'b.txt', 'b\n');
    await commitAll(dir, 'task');
    const files = (await git(dir, ['ls-files'])).split('\n');
    expect(files.some((f) => f.includes('generated'))).toBe(false);
    await removeWorktree(main, dir, 'factory-task/gen');
  });
});
