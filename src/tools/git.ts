import { execa } from 'execa';
import { identityArgs } from './identity';
import { scrub } from '../util/scrub';

export async function git(cwd: string, args: string[]): Promise<string> {
  const r = await execa('git', [...identityArgs(), '-c', 'core.autocrlf=false', ...args], { cwd, reject: false });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}
export const headSha = (cwd: string) => git(cwd, ['rev-parse', 'HEAD']);
export async function changedFiles(cwd: string, base: string): Promise<string[]> {
  const tracked = await git(cwd, ['diff', '--name-only', base]);
  const untracked = await git(cwd, ['ls-files', '--others', '--exclude-standard']);
  return [...new Set([...tracked.split('\n'), ...untracked.split('\n')].map((s) => s.trim()).filter(Boolean))];
}
export async function commitAll(cwd: string, message: string): Promise<string | null> {
  await git(cwd, ['add', '-A']);
  if (!(await git(cwd, ['status', '--porcelain'])).trim()) return null;
  await git(cwd, ['commit', '-q', '-m', message]);
  return headSha(cwd);
}
export async function cloneRepo(src: string, dest: string): Promise<void> {
  if (!src || src.startsWith("-")) throw new Error("Invalid repository location");
  // core.autocrlf=false: the clone must match the repo bytes, like every other git call here. "--" ends option parsing.
  const r = await execa("git", ["-c", "core.autocrlf=false", "clone", "-q", "--", src, dest], { reject: false });
  if (r.exitCode !== 0) throw new Error(scrub(`git clone failed: ${r.stderr}`));
}
export const createBranch = (cwd: string, name: string) => git(cwd, ['checkout', '-q', '-b', name]);

/**
 * Continue from another run's work: clone its workdir, branch from its branch tip, then point `origin`
 * back at the real repository so publishing still goes to the fork and not to the old workdir.
 */
export async function cloneOnto(src: string, dest: string, baseBranch: string, newBranch: string, remoteUrl: string): Promise<void> {
  await cloneRepo(src, dest);
  await git(dest, ['checkout', '-q', '-b', newBranch, `origin/${baseBranch}`]);
  await git(dest, ['remote', 'set-url', 'origin', remoteUrl]);
}
export const diffText = (cwd: string, base: string) => git(cwd, ['diff', base]);
/** Discard everything after `sha`: commits, tracked edits and untracked files (ignored files such as node_modules stay). */
export async function resetTo(cwd: string, sha: string): Promise<void> {
  await git(cwd, ['reset', '-q', '--hard', sha]);
  await git(cwd, ['clean', '-fdq']);
}
