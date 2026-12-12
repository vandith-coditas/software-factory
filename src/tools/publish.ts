import { execa } from 'execa';
import { identityArgs } from './identity';
import { scrub } from '../util/scrub';

export type Bump = 'major' | 'minor' | 'patch';

/** Conventional Commits: BREAKING CHANGE or "!" => major, feat => minor, anything else => patch. */
export function bumpFor(messages: string[]): Bump {
  let bump: Bump = 'patch';
  for (const m of messages) {
    const subject = m.split('\n')[0];
    if (/^[a-z]+(\([^)]*\))?!:/.test(subject) || /^BREAKING[ -]CHANGE:/m.test(m)) return 'major';
    if (/^feat(\([^)]*\))?:/.test(subject)) bump = 'minor';
  }
  return bump;
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
export function parseTag(tag: string, prefix: string): [number, number, number] | null {
  if (!tag.startsWith(prefix)) return null;
  const m = SEMVER.exec(tag.slice(prefix.length));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** First release is <prefix>0.1.0. Before 1.0 a breaking change bumps minor (the usual 0.x convention). */
export function nextVersion(last: string | null, bump: Bump, prefix: string): string {
  const cur = last ? parseTag(last, prefix) : null;
  if (!cur) return `${prefix}0.1.0`;
  const [maj, min, pat] = cur;
  if (bump === 'major') return maj === 0 ? `${prefix}0.${min + 1}.0` : `${prefix}${maj + 1}.0.0`;
  if (bump === 'minor') return `${prefix}${maj}.${min + 1}.0`;
  return `${prefix}${maj}.${min}.${pat + 1}`;
}

/** A git call that never throws and never leaks credentials (remote URLs may carry tokens). */
export async function gitSafe(cwd: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  const r = await execa('git', [...identityArgs(), '-c', 'core.autocrlf=false', ...args], { cwd, reject: false, env: { GIT_TERMINAL_PROMPT: '0' } });
  return { ok: r.exitCode === 0, out: String(r.stdout ?? '').trim(), err: scrub(String(r.stderr ?? '').trim()) };
}

export async function latestVersionTag(cwd: string, prefix: string): Promise<string | null> {
  const r = await gitSafe(cwd, ['tag', '--list', `${prefix}*`]);
  const tags = r.out.split('\n').map((t) => t.trim()).filter((t) => parseTag(t, prefix));
  tags.sort((a, b) => { const x = parseTag(a, prefix)!, y = parseTag(b, prefix)!; return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
  return tags.length ? tags[tags.length - 1] : null;
}

export async function commitMessagesSince(cwd: string, tag: string | null, ref: string): Promise<string[]> {
  const r = await gitSafe(cwd, ['log', '--format=%B%x1e', tag ? `${tag}..${ref}` : ref]);
  return r.out.split('\x1e').map((s) => s.trim()).filter(Boolean);
}
