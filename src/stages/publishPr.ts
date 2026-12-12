import type { Gh } from '../tools/gh';
import { prNumber } from '../tools/gh';
import type { PublishResult, PublishSettings } from './publish';

export interface PrDeps { gh: Gh; sleep: (ms: number) => Promise<void>; repoSlug: string }
export interface PrOutcome { pr?: NonNullable<PublishResult['pr']>; mergeCommit?: string; problem?: string; note?: string }
interface PrCtx { workdir: string; runId: string; requirement: string; bus: { emit: (runId: string, type: string, data?: Record<string, unknown>) => unknown } }

const first = (s: string) => s.split('\n').find((l) => l.trim()) ?? s;
/** gh's wording when a PR cannot merge yet: it tells the caller to use --auto. */
const NOT_READY = /--auto|not mergeable|base branch policy|required status check|review is required|merge is blocked/i;
const POLL_MS = 15_000;

/**
 * Open (or reuse) a pull request for the run's branch and merge it within the repo's own rules: a plain merge first,
 * then GitHub auto-merge if requirements are not met yet. Never `--admin`, never a force push.
 */
export async function publishViaPr(ctx: PrCtx, s: PublishSettings, branch: string, tasks: { id: string; title: string }[], d: PrDeps): Promise<PrOutcome> {
  const { gh } = d; const cwd = ctx.workdir; const repo = ['--repo', d.repoSlug];
  const method = `--${s.prMergeMethod ?? 'squash'}`;

  const listed = await gh.run(cwd, ['pr', 'list', ...repo, '--head', branch, '--state', 'open', '--json', 'number,url']);
  if (!listed.ok) return { problem: `GitHub CLI failed: ${first(listed.err)}. Install gh and run "gh auth login" so the factory can open pull requests. The branch ${branch} is pushed.` };
  let found: { number: number; url: string } | undefined;
  try { found = (JSON.parse(listed.out || '[]') as { number: number; url: string }[])[0]; } catch { /* treat as none */ }

  let number = found?.number; let url = found?.url ?? '';
  if (!number) {
    const title = (ctx.requirement.split('\n')[0] || `Run ${ctx.runId}`).slice(0, 72);
    const body = `${ctx.requirement}\n\nTasks:\n${tasks.map((t) => `- ${t.id}: ${t.title}`).join('\n') || '- (none)'}\n\nOpened by the software factory (run ${ctx.runId}).`;
    const c = await gh.run(cwd, ['pr', 'create', ...repo, '--base', s.trunk, '--head', branch, '--title', title, '--body', body]);
    if (!c.ok) return { problem: `could not open a pull request: ${first(c.err)}` };
    url = c.out.split('\n').filter(Boolean).pop() ?? '';
    number = prNumber(url);
    if (!number) return { problem: `a pull request was opened but its number could not be read from: ${url.slice(0, 200)}` };
  }
  ctx.bus.emit(ctx.runId, 'publish.pr', { number, url });
  const pr = (state: 'open' | 'auto_merge' | 'merged') => ({ number: number!, url, state });

  const merged = async (): Promise<PrOutcome> => {
    const v = await gh.run(cwd, ['pr', 'view', String(number), ...repo, '--json', 'state,mergeCommit']);
    let oid: string | undefined;
    try { oid = (JSON.parse(v.out || '{}') as { mergeCommit?: { oid?: string } | null }).mergeCommit?.oid; } catch { /* no commit known */ }
    return { pr: pr('merged'), mergeCommit: oid };
  };

  const m = await gh.run(cwd, ['pr', 'merge', String(number), ...repo, method]);
  if (m.ok) return merged();
  if (!NOT_READY.test(m.err)) return { pr: pr('open'), problem: `pull request #${number} is open but could not be merged: ${first(m.err)}` };

  const a = await gh.run(cwd, ['pr', 'merge', String(number), ...repo, '--auto', method]);
  if (!a.ok) return { pr: pr('open'), problem: `pull request #${number} is open but auto-merge could not be enabled (${first(a.err)}). It needs a person, for example an approval, or auto-merge turned on for the repository.` };

  const polls = Math.ceil((s.prWaitSec ?? 300) * 1000 / POLL_MS);
  for (let i = 0; i < polls; i++) {
    const v = await gh.run(cwd, ['pr', 'view', String(number), ...repo, '--json', 'state,mergeCommit']);
    let state = ''; try { state = (JSON.parse(v.out || '{}') as { state?: string }).state ?? ''; } catch { /* keep waiting */ }
    if (state === 'MERGED') return merged();
    if (state === 'CLOSED') return { pr: pr('open'), problem: `pull request #${number} was closed without merging` };
    await d.sleep(POLL_MS);
  }
  return { pr: pr('auto_merge'), note: `pull request #${number} will merge itself when its required checks pass; no tag or trunk update yet` };
}
