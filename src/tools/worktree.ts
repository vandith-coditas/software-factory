import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, rmdirSync, statSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { commitAll, git, headSha, resetTo } from './git';

const SKIP_IGNORED = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.turbo', '.cache', '.factory-state']);
const MAX_COPY_BYTES = 100 * 1024 * 1024;
const dirBytes = (p: string): number => { let n = 0; for (const e of readdirSync(p, { withFileTypes: true })) { const f = join(p, e.name); n += e.isDirectory() ? dirBytes(f) : statSync(f).size; if (n > MAX_COPY_BYTES) break; } return n; };

/** Generated code that git ignores (a Prisma client, GraphQL types) is not in a fresh checkout, so typecheck and build fail there. Copy those folders over; they stay ignored, so they are never committed. */
export async function copyIgnoredDirs(main: string, dir: string): Promise<string[]> {
  const copied: string[] = [];
  const out = await git(main, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory']).catch(() => '');
  for (const raw of out.split('\n')) {
    const rel = raw.trim().replace(/\/$/, ''); if (!rel || !raw.trim().endsWith('/')) continue;
    if (rel.split('/').some((seg) => SKIP_IGNORED.has(seg))) continue;
    const from = join(main, rel), to = join(dir, rel);
    try { if (existsSync(to) || dirBytes(from) > MAX_COPY_BYTES) continue; mkdirSync(dirname(to), { recursive: true }); cpSync(from, to, { recursive: true }); copied.push(rel); } catch { /* a folder that cannot be copied is not worth failing the task */ }
  }
  return copied;
}

const linkExists = (p: string) => { try { lstatSync(p); return true; } catch { return false; } };

/**
 * A second checkout of `main` at `base`, on a new branch, so a task can build without touching the main workdir.
 * Dependencies are shared, not reinstalled: `node_modules` is a junction/symlink to the main one, and is excluded from git
 * so `git add -A` can never commit the link.
 */
export async function addWorktree(main: string, dir: string, branch: string, base: string): Promise<void> {
  mkdirSync(dirname(dir), { recursive: true });
  await git(main, ['worktree', 'add', '-q', '-b', branch, dir, base]);
  const nm = join(main, 'node_modules');
  if (existsSync(nm) && !linkExists(join(dir, 'node_modules'))) {
    const exclude = resolve(dir, (await git(dir, ['rev-parse', '--git-path', 'info/exclude'])).trim());
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, '\n/node_modules\n');
    symlinkSync(nm, join(dir, 'node_modules'), 'junction');
  }
  await copyIgnoredDirs(main, dir);
}

/** Remove a task's worktree and branch. Never throws. The link to the shared node_modules is removed first, on its own, so no delete can follow it into the real folder. */
export async function removeWorktree(main: string, dir: string, branch: string): Promise<void> {
  const link = join(dir, 'node_modules');
  try { if (lstatSync(link).isSymbolicLink()) { try { unlinkSync(link); } catch { rmdirSync(link); } } } catch { /* no link */ }
  let linkGone = true;
  try { linkGone = !lstatSync(link).isSymbolicLink(); } catch { /* not there */ }
  try { await git(main, ['worktree', 'remove', '--force', dir]); }
  catch { if (linkGone) try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } } // never fall back to a recursive delete while the link is still there
  try { await git(main, ['worktree', 'prune']); } catch { /* best effort */ }
  try { await git(main, ['branch', '-D', branch]); } catch { /* already gone */ }
}

/**
 * Land a finished task branch in `main` as one commit. On a conflict, or any other failure, `main` is put back
 * exactly where it was (clean) and `{ ok: false }` says why. `commit` is null when the branch changed nothing.
 */
export async function integrateSquash(main: string, branch: string, message: string): Promise<{ ok: true; commit: string | null } | { ok: false; reason: string }> {
  const before = await headSha(main);
  try {
    await git(main, ['merge', '--squash', branch]);
    const unmerged = (await git(main, ['status', '--porcelain'])).split('\n').filter((l) => /^(UU|AA|DD|AU|UA|DU|UD) /.test(l));
    if (unmerged.length) throw new Error(`merge conflict in ${unmerged.map((l) => l.slice(3)).join(', ')}`);
    return { ok: true, commit: await commitAll(main, message) };
  } catch (e) {
    let reason = (e as Error).message.split('\n')[0].replace(/ failed:\s*$/, ' failed');
    try {
      const conflicts = (await git(main, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);
      if (conflicts.length && !reason.startsWith('merge conflict')) reason = `merge conflict in ${conflicts.join(', ')}`;
    } catch { /* keep the git message */ }
    try { await resetTo(main, before); } catch { /* best effort */ }
    return { ok: false, reason };
  }
}
