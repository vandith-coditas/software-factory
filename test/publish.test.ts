import { describe, it, expect, beforeEach } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { bumpFor, nextVersion } from '../src/tools/publish';
import { publishRun, type PublishSettings } from '../src/stages/publish';
import { cloneRepo, commitAll, createBranch, git } from '../src/tools/git';

const S: PublishSettings = { enabled: true, remote: 'origin', trunk: 'main', tagPrefix: 'v', pushBranch: true, mergeToTrunk: true };
const sh = (cwd: string, args: string[]) => execa('git', args, { cwd }).then((r) => r.stdout.trim());

describe('versioning', () => {
  it('derives the bump from conventional commits', () => {
    expect(bumpFor(['fix: a'])).toBe('patch');
    expect(bumpFor(['fix: a', 'feat(x): b'])).toBe('minor');
    expect(bumpFor(['feat!: b'])).toBe('major');
    expect(bumpFor(['fix: a\n\nBREAKING CHANGE: gone'])).toBe('major');
    expect(bumpFor(['chore: nothing'])).toBe('patch');
  });
  it('computes the next tag; first is v0.1.0; breaking before 1.0 bumps minor', () => {
    expect(nextVersion(null, 'patch', 'v')).toBe('v0.1.0');
    expect(nextVersion('v1.2.3', 'patch', 'v')).toBe('v1.2.4');
    expect(nextVersion('v1.2.3', 'minor', 'v')).toBe('v1.3.0');
    expect(nextVersion('v1.2.3', 'major', 'v')).toBe('v2.0.0');
    expect(nextVersion('v0.4.1', 'major', 'v')).toBe('v0.5.0');
    expect(nextVersion('rel-1.0.0', 'patch', 'rel-')).toBe('rel-1.0.1');
  });
});

describe('publishRun', () => {
  let root: string, fork: string, work: string, events: any[];
  const ok = async () => true;
  const mkCtx = (settings: Partial<PublishSettings> & { upstream?: string } = {}) => ({
    runId: 'r1', workdir: work, requirement: 'add multiply', bus: { emit: (_r: string, type: string, data: any) => events.push({ type, data }) },
    config: { get: () => ({ publish: { ...S, ...settings } }) },
  });
  const commit = async (cwd: string, file: string, msg: string) => { writeFileSync(join(cwd, file), `${msg}\n`); await commitAll(cwd, msg); };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'pub-'));
    const seed = join(root, 'seed'); fork = join(root, 'fork.git'); work = join(root, 'work');
    mkdirSync(seed);
    await git(seed, ['init', '-q', '-b', 'main']); await commit(seed, 'a.txt', 'init');
    await execa('git', ['clone', '-q', '--bare', seed, fork]);
    await cloneRepo(fork, work);
    await createBranch(work, 'factory/r1');
    events = [];
  });

  it('does nothing when publishing is disabled', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const r = await publishRun(mkCtx({ enabled: false }) as any, { status: 'completed', tasks: [] }, ok);
    expect(r.skipped.join()).toMatch(/disabled/);
    expect(await sh(fork, ['branch', '--list', 'factory/*'])).toBe('');
  });

  it('pushes the branch, fast-forwards the trunk and tags the first release v0.1.0', async () => {
    await commit(work, 'b.txt', 'feat(factory): add b [t1]');
    const r = await publishRun(mkCtx() as any, { status: 'completed', tasks: [{ id: 't1', title: 'add b' }] }, ok);
    const head = await sh(work, ['rev-parse', 'HEAD']);
    expect(await sh(fork, ['rev-parse', 'main'])).toBe(head);
    expect(await sh(fork, ['rev-parse', 'factory/r1'])).toBe(head);
    expect(await sh(fork, ['tag', '--list'])).toBe('v0.1.0');
    expect(await sh(fork, ['cat-file', '-t', 'v0.1.0'])).toBe('tag'); // annotated
    expect(await sh(fork, ['tag', '-n9', '--list', 'v0.1.0'])).toMatch(/r1/);
    expect(r).toMatchObject({ branch: 'factory/r1', trunkCommit: head, tag: 'v0.1.0', skipped: [] });
  });

  it('bumps from the last tag: fix is a patch, feat a minor', async () => {
    await commit(work, 'b.txt', 'feat: b');
    await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, ok); // v0.1.0
    await execa('git', ['checkout', '-q', '-b', 'factory/r2', 'main'], { cwd: work });
    await commit(work, 'c.txt', 'fix: c');
    expect((await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, ok)).tag).toBe('v0.1.1');
    await execa('git', ['checkout', '-q', '-b', 'factory/r3', 'main'], { cwd: work });
    await commit(work, 'd.txt', 'feat: d');
    expect((await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, ok)).tag).toBe('v0.2.0');
  });

  it('rebases onto a moved trunk, re-verifies, then fast-forwards', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const other = join(root, 'other'); await cloneRepo(fork, other);
    await commit(other, 'z.txt', 'fix: z'); await git(other, ['push', '-q', 'origin', 'HEAD:main']);
    let verified = 0;
    const r = await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, async () => { verified++; return true; });
    expect(verified).toBe(1);
    const log = await sh(fork, ['log', '--format=%s', 'main']);
    expect(log).toMatch(/feat: b/); expect(log).toMatch(/fix: z/);
    expect(r.tag).toBe('v0.1.0');
  });

  it('leaves the trunk untouched when re-verification after a rebase fails', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const other = join(root, 'other'); await cloneRepo(fork, other);
    await commit(other, 'z.txt', 'fix: z'); await git(other, ['push', '-q', 'origin', 'HEAD:main']);
    const before = await sh(fork, ['rev-parse', 'main']);
    const r = await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, async () => false);
    expect(await sh(fork, ['rev-parse', 'main'])).toBe(before);
    expect(await sh(fork, ['tag', '--list'])).toBe('');
    expect(r.tag).toBeUndefined();
    expect(r.skipped.join()).toMatch(/verif/i);
    expect(r.problems).toHaveLength(1);
    expect(await sh(fork, ['rev-parse', 'factory/r1'])).toBeTruthy(); // branch stays pushed
  });

  it('leaves the trunk untouched on a rebase conflict and restores the branch', async () => {
    await commit(work, 'a.txt', 'feat: change a one way');
    const mine = await sh(work, ['rev-parse', 'HEAD']);
    const other = join(root, 'other'); await cloneRepo(fork, other);
    await commit(other, 'a.txt', 'fix: change a another way'); await git(other, ['push', '-q', 'origin', 'HEAD:main']);
    const before = await sh(fork, ['rev-parse', 'main']);
    const r = await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, ok);
    expect(await sh(fork, ['rev-parse', 'main'])).toBe(before);
    expect(r.skipped.join()).toMatch(/conflict/i);
    expect(await sh(work, ['rev-parse', 'HEAD'])).toBe(mine);
    expect(await sh(work, ['status', '--porcelain'])).toBe('');
    expect(r.problems).toHaveLength(1);
  });

  it('pushes only the branch when the run did not fully complete: no trunk update, no tag', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const before = await sh(fork, ['rev-parse', 'main']);
    const r = await publishRun(mkCtx() as any, { status: 'completed_with_issues', tasks: [] }, ok);
    expect(await sh(fork, ['rev-parse', 'main'])).toBe(before);
    expect(await sh(fork, ['tag', '--list'])).toBe('');
    expect(await sh(fork, ['rev-parse', 'factory/r1'])).toBeTruthy();
    expect(r.skipped.join()).toMatch(/completed_with_issues|not fully/);
  });

  it('refuses to push to a remote that matches the configured upstream', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const url = await sh(work, ['remote', 'get-url', 'origin']);
    const r = await publishRun(mkCtx({ upstream: url }) as any, { status: 'completed', tasks: [] }, ok);
    expect(r.skipped.join()).toMatch(/upstream/i);
    expect(await sh(fork, ['branch', '--list', 'factory/*'])).toBe('');
    expect(await sh(fork, ['tag', '--list'])).toBe('');
  });

  it('a push failure never throws: it is recorded as skipped and a ticket', async () => {
    await commit(work, 'b.txt', 'feat: b');
    await git(work, ['remote', 'set-url', 'origin', join(root, 'does-not-exist.git')]);
    const r = await publishRun(mkCtx() as any, { status: 'completed', tasks: [] }, ok);
    expect(r.skipped.length).toBeGreaterThan(0);
    expect(r.tag).toBeUndefined();
    expect(r.problems.length).toBeGreaterThan(0);
  });

  it('never force-pushes: a diverged remote branch is reported, not overwritten', async () => {
    await commit(work, 'b.txt', 'feat: b');
    const other = join(root, 'other'); await cloneRepo(fork, other);
    await createBranch(other, 'factory/r1'); await commit(other, 'q.txt', 'fix: q'); await git(other, ['push', '-q', 'origin', 'factory/r1']);
    const remoteBranch = await sh(fork, ['rev-parse', 'factory/r1']);
    await publishRun(mkCtx({ mergeToTrunk: false }) as any, { status: 'completed', tasks: [] }, ok);
    expect(await sh(fork, ['rev-parse', 'factory/r1'])).toBe(remoteBranch);
  });
});
