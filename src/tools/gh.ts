import { execa } from 'execa';
import { scrub } from '../util/scrub';

export interface GhResult { ok: boolean; out: string; err: string }
export interface Gh { run(cwd: string, args: string[]): Promise<GhResult> }

/** The GitHub CLI, using the login the person already did with `gh auth login`. The factory never sees or stores a token. */
export const realGh: Gh = {
  async run(cwd, args) {
    try {
      const r = await execa('gh', args, { cwd, reject: false, env: { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' } });
      return { ok: r.exitCode === 0, out: String(r.stdout ?? '').trim(), err: scrub(String(r.stderr ?? '').trim()) };
    } catch (e) { return { ok: false, out: '', err: `GitHub CLI (gh) could not run: ${scrub((e as Error).message)}` }; }
  },
};

export const prNumber = (url: string): number | undefined => { const m = /\/pull\/(\d+)/.exec(url); return m ? Number(m[1]) : undefined; };

/** `owner/name` for a github.com remote (https or ssh); undefined for anything else, including local paths. */
export function repoSlug(remoteUrl: string): string | undefined {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(remoteUrl.trim());
  return m ? `${m[1]}/${m[2]}` : undefined;
}
