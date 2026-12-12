import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../tools/sandbox';
import type { Conventions } from '../schemas';

const DB_ENV = /^(DATABASE_URL|DB_URL|DATABASE_URI|POSTGRES(QL)?_(URL|URI)|PG(URL|HOST))$/i;
/** True when the project environment points at a database. Nothing is reset without one. */
export const hasDbEnv = (env?: Record<string, string>): boolean => Object.keys(env ?? {}).some((k) => DB_ENV.test(k) && (env as Record<string, string>)[k]);

export interface DbCommand { cwd: string; command: string; script: string }

const scriptsOf = (dir: string): Record<string, string> => {
  try { return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).scripts ?? {}; } catch { return {}; }
};

/**
 * The target's own database scripts, from package.json at the root and in apps/*: `db:reset` alone when present
 * (it is expected to migrate and seed), otherwise `db:migrate` then `db:seed`.
 */
export function dbResetCommands(workdir: string, pm: Conventions['packageManager']): DbCommand[] {
  const run = (s: string) => (pm === 'pnpm' ? `pnpm run ${s}` : pm === 'yarn' ? `yarn ${s}` : `npm run ${s}`);
  const dirs = [workdir];
  const apps = join(workdir, 'apps');
  if (existsSync(apps)) dirs.push(...readdirSync(apps).map((a) => join(apps, a)).filter((d) => existsSync(join(d, 'package.json'))));
  const out: DbCommand[] = [];
  for (const cwd of dirs) {
    const s = scriptsOf(cwd);
    const names = s['db:reset'] ? ['db:reset'] : ['db:migrate', 'db:seed'].filter((n) => s[n]);
    for (const n of names) out.push({ cwd, command: run(n), script: n });
  }
  return out;
}

export interface DbResetResult { ran: boolean; ok: boolean; steps: { command: string; ok: boolean; output: string }[] }

export async function runDbReset(cwd: string, conventions: Conventions, env: Record<string, string> | undefined, timeoutSec: number): Promise<DbResetResult> {
  if (!hasDbEnv(env)) return { ran: false, ok: true, steps: [] };
  const cmds = dbResetCommands(cwd, conventions.packageManager);
  const steps: DbResetResult['steps'] = [];
  for (const c of cmds) {
    const r = await runCommand(c.cwd, c.command, timeoutSec, 1500, env);
    steps.push({ command: c.command, ok: r.ok, output: r.output });
    if (!r.ok) return { ran: true, ok: false, steps };
  }
  return { ran: steps.length > 0, ok: true, steps };
}
