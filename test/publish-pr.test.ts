import { describe, it, expect, beforeEach } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { detectMode, publishRun, type PublishSettings } from '../src/stages/publish';
import { prNumber, repoSlug, type Gh, type GhResult } from '../src/tools/gh';
import { cloneRepo, commitAll, createBranch, git } from '../src/tools/git';

const S: PublishSettings = { enabled: true, remote: 'origin', trunk: 'main', tagPrefix: 'v', pushBranch: true, mergeToTrunk: true, mode: 'pr', prMergeMethod: 'squash', prWaitSec: 30 };
const sh = (cwd: string, args: string[]) => execa('git', args, { cwd }).then((r) => r.stdout.trim());

let root: string, fork: string, work: string, events: any[];
const ok = async () => true;
const mkCtx = (settings: Partial<PublishSettings> = {}) => ({
  runId: 'r1', workdir: work, requirement: 'add multiply\n\nwith tests', bus: { emit: (_r: string, type: string, data: any) => events.push({ type, data }) },
  config: { get: () => ({ publish: { ...S, ...settings } }) },
});
const commit = async (cwd: string, file: string, msg: string) => { writeFileSync(join(cwd, file), `${msg}\n`); await commitAll(cwd, msg); };

/** A scripted GitHub CLI. `script` answers each call; every call is recorded. */
class FakeGh implements Gh {
  calls: string[][] = [];
  constructor(private script: (args: string[]) => GhResult | Promise<GhResult>) {}
  async run(_cwd: string, args: string[]) { this.calls.push(args); return this.script(args); }
}
const R = (out = '', ok = true, err = ''): GhResult => ({ ok, out, err });
const has = (gh: FakeGh, ...words: string[]) => gh.calls.some((c) => words.every((w) => c.includes(w)));

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'pubpr-'));
  const seed = join(root, 'seed'); fork = join(root, 'fork.git'); work = join(root, 'work');
  mkdirSync(seed);
  await git(seed, ['init', '-q', '-b', 'main']); await commit(seed, 'a.txt', 'init');
  await execa('git', ['clone', '-q', '--bare', seed, fork]);
  await cloneRepo(fork, work);
  await createBranch(work, 'factory/r1');
  events = [];
});

describe('gh helpers', () => {
  it('reads the PR number from the url gh prints', () => {
    expect(prNumber('https://github.com/acme/app/pull/42')).toBe(42);
    expect(prNumber('no url here')).toBeUndefined();
  });
  it('reads owner/name from github remotes and nothing else', () => {
    expect(repoSlug('https://github.com/acme/app.git')).toBe('acme/app');
    expect(repoSlug('git@github.com:acme/app.git')).toBe('acme/app');
    expect(repoSlug('https://github.com/acme/app/')).toBe('acme/app');
    expect(repoSlug('/tmp/some/local/path')).toBeUndefined();
    expect(repoSlug('https://gitlab.com/acme/app.git')).toBeUndefined();
  });
});

describe('detectMode', () => {
  it('REVIEW FOCUS 4: a repo with only trunk and the factory\'s own branches is trunk-based', async () => {
    await commit(work, 'b.txt', 'feat: b');
    await git(work, ['push', 'origin', 'factory/r1']); await git(work, ['push', 'origin', 'factory/r0']).catch(() => {});
    expect(await detectMode(work, S)).toBe('trunk');
  });
  it('another branch means a PR repo', async () => {
    await git(work, ['push', 'origin', 'factory/r1:refs/heads/develop']);
    expect(await detectMode(work, S)).toBe('pr');
  });
  it('an unreachable remote falls back to trunk (the existing behaviour)', async () => {
    await git(work, ['remote', 'set-url', 'origin', join(root, 'nope.git')]);
    expect(await detectMode(work, S)).toBe('trunk');
  });
});

const URL7 = 'https://github.com/acme/app/pull/7';
const deps = (gh: Gh) => ({ gh, sleep: async () => {}, repoSlug: 'acme/app' });
const MERGED_NOT_READY = 'X Pull request #7 is not mergeable: the base branch policy prohibits the merge.\nTo have the pull request merged after all the requirements have been met, add the `--auto` flag.';

/** gh that behaves like a repo with no required checks: create returns a url, merge pushes the branch to main. */
const mergingGh = () => new FakeGh(async (a) => {
  if (a[0] === 'pr' && a[1] === 'list') return R('[]');
  if (a[0] === 'pr' && a[1] === 'create') return R(URL7);
  if (a[0] === 'pr' && a[1] === 'merge') { await git(work, ['push', 'origin', 'HEAD:refs/heads/main']); return R(); }
  if (a[0] === 'pr' && a[1] === 'view') return R(JSON.stringify({ state: 'MERGED', mergeCommit: { oid: await sh(work, ['rev-parse', 'HEAD']) } }));
  return R('', false, `unexpected gh call: ${a.join(' ')}`);
});

describe('publish through a pull request', () => {
  it('opens a PR, merges it, and tags the merged commit', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const gh = mergingGh();
    const r = await publishRun(mkCtx() as any, { status: 'completed', tasks: [{ id: 't1', title: 'add b' }] }, ok, deps(gh));
    const head = await sh(work, ['rev-parse', 'HEAD']);
    expect(r.pr).toEqual({ number: 7, url: URL7, state: 'merged' });
    expect(r).toMatchObject({ branch: 'factory/r1', trunkCommit: head, tag: 'v0.1.0', skipped: [] });
    expect(await sh(fork, ['tag', '--list'])).toBe('v0.1.0');
    expect(gh.calls.find((c) => c[1] === 'create')).toEqual(expect.arrayContaining(['--repo', 'acme/app', '--base', 'main', '--head', 'factory/r1']));
  });

  it('REVIEW FOCUS 1: never asks gh to bypass protection', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const gh = new FakeGh((a) => (a[1] === 'merge' && !a.includes('--auto') ? R('', false, MERGED_NOT_READY) : mergingGh().run('', a)));
    await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, ok, deps(gh));
    expect(gh.calls.flat().some((x) => /admin/i.test(x))).toBe(false);
  });

  it('REVIEW FOCUS 6: checks still pending: enables auto-merge, waits, then leaves the PR open without a ticket, tag or trunk move', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const gh = new FakeGh(async (a) => {
      if (a[1] === 'list') return R('[]');
      if (a[1] === 'create') return R(URL7);
      if (a[1] === 'merge' && !a.includes('--auto')) return R('', false, MERGED_NOT_READY);
      if (a[1] === 'merge') return R(); // --auto accepted
      if (a[1] === 'view') return R(JSON.stringify({ state: 'OPEN', mergeCommit: null }));
      return R('', false, 'unexpected');
    });
    const before = await sh(fork, ['rev-parse', 'main']);
    const r = await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, ok, deps(gh));
    expect(r.pr).toMatchObject({ number: 7, state: 'auto_merge' });
    expect(r.tag).toBeUndefined(); expect(r.trunkCommit).toBeUndefined();
    expect(r.problems).toEqual([]);
    expect(r.skipped.join(' ')).toMatch(/merge itself|auto-merge/i);
    expect(await sh(fork, ['rev-parse', 'main'])).toBe(before);
    expect(has(gh, 'merge', '--auto', '--squash')).toBe(true);
  });

  it('auto-merge not allowed on the repo: leaves the PR open and raises a ticket', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const gh = new FakeGh((a) => {
      if (a[1] === 'list') return R('[]'); if (a[1] === 'create') return R(URL7);
      if (a[1] === 'merge' && !a.includes('--auto')) return R('', false, MERGED_NOT_READY);
      return R('', false, 'GraphQL: Auto merge is not allowed for this repository (enablePullRequestAutoMerge)');
    });
    const r = await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, ok, deps(gh));
    expect(r.pr).toMatchObject({ state: 'open' });
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0].description).toMatch(/auto-merge/i);
  });

  it('a merge that fails for another reason leaves the PR open and raises a ticket', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const gh = new FakeGh((a) => {
      if (a[1] === 'list') return R('[]'); if (a[1] === 'create') return R(URL7);
      return R('', false, 'GraphQL: Pull request has merge conflicts');
    });
    const r = await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, ok, deps(gh));
    expect(r.pr).toMatchObject({ number: 7, state: 'open' });
    expect(r.problems[0].description).toContain('merge conflicts');
    expect(has(gh, '--auto')).toBe(false); // no point enabling auto-merge for a conflict
  });

  it('REVIEW FOCUS 2: reuses an open PR for the branch instead of opening a second one', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const gh = new FakeGh((a) => {
      if (a[1] === 'list') return R(JSON.stringify([{ number: 9, url: 'https://github.com/acme/app/pull/9' }]));
      if (a[1] === 'merge') return R();
      if (a[1] === 'view') return R(JSON.stringify({ state: 'MERGED', mergeCommit: { oid: 'abc' } }));
      return R('', false, 'unexpected');
    });
    const r = await publishRun(mkCtx({ tagPrefix: 'v' }) as any, { status: 'completed', tasks: [] }, ok, deps(gh));
    expect(has(gh, 'create')).toBe(false);
    expect(r.pr?.number).toBe(9);
  });

  it('REVIEW FOCUS 3: gh missing or not logged in: the branch stays pushed, one ticket explains, nothing throws', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const gh = new FakeGh(() => R('', false, 'GitHub CLI (gh) could not run: spawn gh ENOENT'));
    const r = await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, ok, deps(gh));
    expect(await sh(fork, ['branch', '--list', 'factory/r1'])).toContain('factory/r1');
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0].description).toMatch(/gh auth login|gh/i);
    expect(r.pr).toBeUndefined(); expect(r.tag).toBeUndefined();
  });

  it('REVIEW FOCUS 3: a remote that is not on GitHub explains itself', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const gh = new FakeGh(() => R('[]'));
    const r = await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, ok, { gh, sleep: async () => {} }); // no slug override: the remote is a local path
    expect(r.problems[0].description).toMatch(/not a GitHub/i);
    expect(gh.calls).toHaveLength(0);
  });

  it('mode auto with only trunk and factory branches publishes to trunk and never calls gh', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const gh = new FakeGh(() => R('', false, 'must not be called'));
    const r = await publishRun(mkCtx({ mode: 'auto' }) as any, { status: 'completed', tasks: [] }, ok, deps(gh));
    expect(gh.calls).toHaveLength(0);
    expect(r.tag).toBe('v0.1.0');
    expect(r.pr).toBeUndefined();
  });

  it('mode auto with another branch on the remote uses a PR', async () => {
    await git(work, ['push', 'origin', 'HEAD:refs/heads/develop']);
    await commit(work, 'b.txt', 'feat: b');
    const gh = mergingGh();
    const r = await publishRun(mkCtx({ mode: 'auto' }) as any, { status: 'completed', tasks: [] }, ok, deps(gh));
    expect(r.pr?.state).toBe('merged');
  });

  it('mode auto: a trunk push refused by branch protection falls back to a PR', async () => {
    const hook = join(fork, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\nwhile read old new ref; do if [ "$ref" = "refs/heads/main" ]; then echo "protected branch hook declined" >&2; exit 1; fi; done\n'); chmodSync(hook, 0o755);
    await commit(work, 'b.txt', 'feat: b');
    const gh = new FakeGh(async (a) => {
      if (a[1] === 'list') return R('[]'); if (a[1] === 'create') return R(URL7); if (a[1] === 'merge') return R();
      return R(JSON.stringify({ state: 'MERGED', mergeCommit: { oid: await sh(work, ['rev-parse', 'HEAD']) } }));
    });
    const r = await publishRun(mkCtx({ mode: 'auto' }) as any, { status: 'completed', tasks: [] }, ok, deps(gh));
    expect(has(gh, 'create')).toBe(true);
    expect(r.pr?.state).toBe('merged');
  });

  it('REVIEW FOCUS 5: a run that did not complete publishes the branch only, in PR mode too', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const gh = new FakeGh(() => R('', false, 'must not be called'));
    const r = await publishRun(mkCtx() as any, { status: 'completed_with_issues', tasks: [] }, ok, deps(gh));
    expect(gh.calls).toHaveLength(0);
    expect(r.branch).toBe('factory/r1');
    expect(r.pr).toBeUndefined();
  });
});
