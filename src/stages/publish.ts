import type { StageContext } from './context';
import { bumpFor, commitMessagesSince, gitSafe, latestVersionTag, nextVersion } from '../tools/publish';
import { realGh, repoSlug as slugOf, type Gh } from '../tools/gh';
import { publishViaPr } from './publishPr';
import { sleep } from '../util/text';
import { scrub } from '../util/scrub';

export interface PublishSettings {
  enabled: boolean; remote: string; trunk: string; tagPrefix: string; pushBranch: boolean; mergeToTrunk: boolean; upstream?: string;
  mode?: 'auto' | 'trunk' | 'pr'; prMergeMethod?: 'squash' | 'merge' | 'rebase'; prWaitSec?: number;
}
export interface PublishResult {
  branch?: string; trunkCommit?: string; tag?: string; skipped: string[];
  pr?: { number: number; url: string; state: 'open' | 'auto_merge' | 'merged' };
  problems: { title: string; description: string }[];
}
type Ctx = Pick<StageContext, 'runId' | 'workdir' | 'requirement' | 'bus' | 'config'>;

const norm = (u: string) => u.trim().toLowerCase().replace(/\.git$/, '').replace(/\/+$/, '');

/** Trunk-based unless the remote has a branch other than the trunk and the factory's own `factory/*` branches. */
export async function detectMode(cwd: string, s: PublishSettings): Promise<'trunk' | 'pr'> {
  const r = await gitSafe(cwd, ['ls-remote', '--heads', s.remote]);
  if (!r.ok) return 'trunk'; // cannot tell: keep the existing behaviour
  const names = r.out.split('\n').map((l) => l.split('\t')[1]?.replace(/^refs\/heads\//, '')).filter((n): n is string => Boolean(n));
  return names.some((n) => n !== s.trunk && !n.startsWith('factory/')) ? 'pr' : 'trunk';
}

async function tagRelease(ctx: Ctx, s: PublishSettings, commit: string, tasks: { id: string; title: string }[], res: PublishResult, skip: (why: string, problem?: boolean) => void): Promise<void> {
  const cwd = ctx.workdir;
  const last = await latestVersionTag(cwd, s.tagPrefix);
  const tag = nextVersion(last, bumpFor(await commitMessagesSince(cwd, last, commit)), s.tagPrefix);
  const msg = `Run ${ctx.runId}\n\nRequirement: ${ctx.requirement}\n\nTasks:\n${tasks.map((t) => `- ${t.id}: ${t.title}`).join('\n') || '- (none)'}`;
  const tg = await gitSafe(cwd, ['tag', '-a', tag, commit, '-m', msg]);
  if (!tg.ok) { skip(`could not create tag ${tag}: ${tg.err.split('\n')[0]}`, true); return; }
  const pg = await gitSafe(cwd, ['push', s.remote, `refs/tags/${tag}`]);
  if (!pg.ok) { skip(`tag ${tag} created locally but push failed: ${pg.err.split('\n')[0]}`, true); return; }
  res.tag = tag; ctx.bus.emit(ctx.runId, 'publish.tag', { tag, commit });
}

/**
 * Publishing to the fork. Pushes the short-lived run branch, and, only for a fully completed run,
 * either fast-forwards the trunk (rebasing and re-verifying if it moved) and pushes an annotated
 * version tag, or opens and merges a pull request when the repo is not trunk-based. Never
 * force-pushes, never throws: every failure becomes a skipped note plus a problem the runner raises as a ticket.
 */
export async function publishRun(ctx: Ctx, input: { status: string; tasks: { id: string; title: string }[] }, verify: () => Promise<boolean>, deps: { gh?: Gh; sleep?: (ms: number) => Promise<void>; repoSlug?: string } = {}): Promise<PublishResult> {
  const s = (ctx.config.get() as unknown as { publish: PublishSettings }).publish;
  const res: PublishResult = { skipped: [], problems: [] };
  const cwd = ctx.workdir;
  const skip = (why: string, problem?: boolean) => {
    res.skipped.push(why);
    if (problem) res.problems.push({ title: 'Publish step skipped', description: why });
    ctx.bus.emit(ctx.runId, 'publish.skipped', { reason: why });
  };
  if (!s.enabled) { res.skipped.push('publish disabled'); return res; }

  const url = await gitSafe(cwd, ['remote', 'get-url', s.remote]);
  if (!url.ok) { skip(`remote "${s.remote}" not found`, true); return res; }
  if (s.upstream && norm(s.upstream) === norm(url.out)) { skip('refusing to push: the remote is the configured upstream, not the fork'); return res; }
  const branch = (await gitSafe(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).out;
  if (!branch || branch === 'HEAD' || branch === s.trunk) { skip(`not on a work branch (${branch || 'detached'}); nothing published`); return res; }

  if (s.pushBranch) {
    const p = await gitSafe(cwd, ['push', s.remote, `${branch}:refs/heads/${branch}`]);
    if (p.ok) { res.branch = branch; ctx.bus.emit(ctx.runId, 'publish.branch', { branch }); }
    else skip(`branch push failed: ${p.err.split('\n')[0]}`, true);
  }
  if (!s.mergeToTrunk) return res;
  if (input.status === 'in_progress') return res; // mid-run: branch push only
  if (input.status !== 'completed') { skip(`run ended ${input.status}, not fully completed: trunk and tag not updated`); return res; }

  const viaPr = async (): Promise<PublishResult> => {
    if (!res.branch) {
      const p = await gitSafe(cwd, ['push', s.remote, `${branch}:refs/heads/${branch}`]); // a PR needs the branch on the remote
      if (!p.ok) { skip(`branch push failed: ${p.err.split('\n')[0]}`, true); return res; }
      res.branch = branch;
    }
    const slug = deps.repoSlug ?? slugOf(url.out);
    if (!slug) { skip(`the remote (${scrub(url.out)}) is not a GitHub repository, so no pull request was opened. The branch ${branch} is pushed.`, true); return res; }
    const o = await publishViaPr(ctx, s, branch, input.tasks, { gh: deps.gh ?? realGh, sleep: deps.sleep ?? sleep, repoSlug: slug });
    if (o.pr) res.pr = o.pr;
    if (o.problem) skip(o.problem, true);
    if (o.note) skip(o.note);
    if (o.pr?.state === 'merged' && o.mergeCommit) {
      res.trunkCommit = o.mergeCommit; ctx.bus.emit(ctx.runId, 'publish.trunk', { trunk: s.trunk, commit: o.mergeCommit });
      const f = await gitSafe(cwd, ['fetch', '--tags', s.remote, `+refs/heads/${s.trunk}:refs/remotes/${s.remote}/${s.trunk}`]);
      if (!f.ok) skip(`merged, but could not fetch ${s.remote}/${s.trunk} to tag it: ${f.err.split('\n')[0]}`, true);
      else await tagRelease(ctx, s, o.mergeCommit, input.tasks, res, skip);
    }
    return res;
  };
  const mode = s.mode === 'pr' ? 'pr' : s.mode === 'auto' ? await detectMode(cwd, s) : 'trunk';
  if (mode === 'pr') return viaPr();

  const f = await gitSafe(cwd, ['fetch', '--tags', s.remote, `+refs/heads/${s.trunk}:refs/remotes/${s.remote}/${s.trunk}`]);
  if (!f.ok) { skip(`could not fetch ${s.remote}/${s.trunk}: ${f.err.split('\n')[0]}`, true); return res; }
  const remoteTrunk = `${s.remote}/${s.trunk}`;
  const head0 = (await gitSafe(cwd, ['rev-parse', 'HEAD'])).out;
  if (head0 === (await gitSafe(cwd, ['rev-parse', remoteTrunk])).out) { skip('nothing new on the branch: trunk already has it'); return res; }

  if (!(await gitSafe(cwd, ['merge-base', '--is-ancestor', remoteTrunk, 'HEAD'])).ok) {
    const rb = await gitSafe(cwd, ['rebase', remoteTrunk]);
    if (!rb.ok) {
      await gitSafe(cwd, ['rebase', '--abort']); await gitSafe(cwd, ['reset', '--hard', head0]);
      skip(`rebase onto ${remoteTrunk} hit a conflict; trunk untouched, branch left for a human`, true); return res;
    }
    if (!(await verify())) {
      await gitSafe(cwd, ['reset', '--hard', head0]);
      skip(`verification failed after rebasing onto ${remoteTrunk}; trunk untouched`, true); return res;
    }
  }

  const head = (await gitSafe(cwd, ['rev-parse', 'HEAD'])).out;
  const pt = await gitSafe(cwd, ['push', s.remote, `HEAD:refs/heads/${s.trunk}`]); // plain push: the server rejects non-fast-forward
  if (!pt.ok) {
    if (s.mode === 'auto' && /protected branch|GH006|GH013|hook declined|remote rejected/i.test(pt.err)) return viaPr(); // the repo does not allow direct pushes: use a PR
    skip(`trunk push rejected: ${pt.err.split('\n')[0]}`, true); return res;
  }
  res.trunkCommit = head; ctx.bus.emit(ctx.runId, 'publish.trunk', { trunk: s.trunk, commit: head });

  await tagRelease(ctx, s, head, input.tasks, res, skip);
  return res;
}
