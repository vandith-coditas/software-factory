import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Conventions } from '../schemas';
import { cloneRepo } from '../tools/git';
import { runCommand } from '../tools/sandbox';
import { spanOf } from '../observability/spanOf';
import { runDbReset } from './dbReset';
import type { StageContext } from './context';

export interface FreshCloneResult { ok: boolean; verified: boolean; detail: string; steps: { name: string; command: string; ok: boolean; output: string }[] }

/**
 * Clone the finished work into an empty temp folder and run what a stranger would: install, database reset, test, build.
 * A failure here means "works on my machine only", so the caller blocks the push.
 */
export function runFreshClone(ctx: StageContext, conventions: Conventions): Promise<FreshCloneResult> {
  return spanOf(ctx, 'stage', 'fresh-clone', {}, async (h) => { const r = await freshInner(ctx, conventions); h.set({ ok: r.ok, verified: r.verified }); return r; });
}

async function freshInner(ctx: StageContext, conventions: Conventions): Promise<FreshCloneResult> {
  const timeout = ctx.config.get().limits.commandTimeoutSec;
  const dir = mkdtempSync(join(tmpdir(), 'fresh-'));
  const steps: FreshCloneResult['steps'] = [];
  const done = (ok: boolean, detail: string): FreshCloneResult => {
    const r = { ok, verified: steps.some((s) => s.name === 'tests'), detail, steps };
    ctx.artifacts.write(ctx.runId, 'fresh-clone.json', r);
    ctx.bus.emit(ctx.runId, 'fresh_clone.checked', { ok, detail });
    return r;
  };
  try {
    try { await cloneRepo(ctx.workdir, dir); } catch (e) { return done(false, `Fresh clone failed: ${(e as Error).message.split('\n')[0]}`); }
    const run = async (name: string, command: string): Promise<boolean> => {
      const r = await runCommand(dir, command, name === 'install' ? Math.max(timeout, 600) : timeout, 3000, ctx.env);
      steps.push({ name, command, ok: r.ok, output: r.output });
      return r.ok;
    };
    const c = conventions.commands;
    if (c.install && !(await run('install', c.install))) return done(false, 'Install failed in a fresh clone');
    const db = await runDbReset(dir, conventions, ctx.env, timeout);
    if (db.ran) { for (const s of db.steps) steps.push({ name: 'database reset', ...s }); if (!db.ok) return done(false, 'Database reset failed in a fresh clone'); }
    if (c.test && !(await run('tests', c.test))) return done(false, 'Tests failed in a fresh clone');
    if (c.build && !(await run('build', c.build))) return done(false, 'Build failed in a fresh clone');
    return done(true, steps.length ? 'Install, database reset, tests and build passed in a fresh clone' : 'Nothing to run in a fresh clone (no commands configured)');
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp only */ } }
}
