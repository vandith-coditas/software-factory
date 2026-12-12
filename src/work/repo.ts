const URL_LIKE = /^(https?:\/\/|ssh:\/\/|git@)/i;

/** One key per repository however it is spelled: `.git`, trailing slashes and (for urls and Windows paths) case do not matter. */
export function normalizeRepo(repo: string): string {
  let s = repo.trim();
  if (URL_LIKE.test(s)) return s.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase();
  s = s.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? s.replace(/\\/g, '/').toLowerCase() : s;
}

export function projectName(repo: string): string {
  const last = repo.trim().split(/[\\/:]/).filter(Boolean).pop() ?? '';
  return last.replace(/\.git$/i, '') || 'project';
}
