import { execa } from 'execa';
import type { Gh } from '../tools/gh';
import { repoSlug } from '../tools/gh';
import { scrub } from '../util/scrub';
import { sleep as realSleep } from '../util/text';

export interface ForkResult { forkUrl: string; forkSlug: string; upstream: string }
export interface ForkDeps { reachable?: (url: string) => Promise<boolean>; sleep?: (ms: number) => Promise<void>; attempts?: number }

/** Can git read the repository with the login the person already set up? Never prompts. */
export const gitReachable = async (url: string): Promise<boolean> => {
  const r = await execa('git', ['ls-remote', '--heads', '--', url], { reject: false, env: { GIT_TERMINAL_PROMPT: '0' }, timeout: 30_000 });
  return r.exitCode === 0;
};

/**
 * Fork the original into the signed-in GitHub account and return the fork's url. Idempotent: an existing fork is reused.
 * Uses only the person's own `gh auth login`; no token is read, stored or put in a url.
 */
export async function forkRepo(gh: Gh, original: string, deps: ForkDeps = {}): Promise<ForkResult> {
  const slug = repoSlug(original);
  if (!slug) throw new Error(`Forking needs a GitHub repository url (https://github.com/owner/name). Got: ${scrub(original)}`);
  const [owner, name] = slug.split('/');
  const who = await gh.run(process.cwd(), ['api', 'user', '--jq', '.login']);
  if (!who.ok || !who.out) throw new Error(`GitHub CLI is not signed in. Run "gh auth login" and try again. (${scrub(who.err).split('\n')[0]})`);
  const login = who.out.trim();
  if (login.toLowerCase() === owner.toLowerCase()) throw new Error(`The signed-in account (${login}) owns ${slug}, so it cannot be forked into the same account. Sign in as another account with "gh auth login".`);
  const forkSlug = `${login}/${name}`;
  const view = await gh.run(process.cwd(), ['repo', 'view', forkSlug, '--json', 'isFork']);
  if (!view.ok) {
    const f = await gh.run(process.cwd(), ['repo', 'fork', slug, '--clone=false']);
    if (!f.ok) throw new Error(`Could not fork ${slug}: ${scrub(f.err).split('\n')[0]}`);
  }
  await gh.run(process.cwd(), ['auth', 'setup-git']); // lets plain git use the gh login; harmless if already set
  const forkUrl = `https://github.com/${forkSlug}.git`;
  const reachable = deps.reachable ?? gitReachable; const sleep = deps.sleep ?? realSleep;
  for (let i = 0; i < (deps.attempts ?? 6); i++) {
    if (await reachable(forkUrl)) return { forkUrl, forkSlug, upstream: `https://github.com/${slug}` };
    await sleep(2000 * (i + 1)); // a new fork can take a few seconds to appear
  }
  throw new Error(`The fork ${forkSlug} is not reachable with git. Check that "gh auth setup-git" worked or that your SSH key has access.`);
}
