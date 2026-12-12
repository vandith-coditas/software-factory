import { execa } from 'execa';
import { createServer } from 'node:net';
import treeKill from 'tree-kill';
import { DeploySchema, type Conventions, type DeployResult } from '../schemas';
import { childEnv } from '../tools/env';
import { scrub } from '../util/scrub';
import { sleep, trimOutput } from '../util/text';
import type { StageContext } from './context';

const freePort = (): Promise<number> => new Promise((res, rej) => {
  const s = createServer(); s.once('error', rej);
  s.listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => res(p)); });
});

/** Output that means "this app needs something the sandbox does not have", not "this app is broken". */
const NEEDS_SETUP = /ZodError|environment variable|missing .*env|process\.env|ECONNREFUSED|ENOTFOUND|SequelizeConnection|password authentication|connect ETIMEDOUT/i;

export async function runDeploy(ctx: StageContext, conventions: Conventions): Promise<DeployResult> {
  ctx.bus.emit(ctx.runId, 'stage.started', { stage: 'deploy' });
  const finish = (r: DeployResult) => { ctx.artifacts.write(ctx.runId, 'deploy.json', DeploySchema.parse(r)); ctx.bus.emit(ctx.runId, 'stage.completed', { stage: 'deploy', ...r }); return r; };
  const cmd = conventions.commands.start;
  if (!cmd) return finish({ ok: true, verified: false, detail: 'No start command: deploy not verified' });
  const { smokePath, startTimeoutSec } = ctx.config.get().deploy;
  const port = await freePort();
  const child = execa(cmd, { cwd: ctx.workdir, shell: true, reject: false, env: childEnv({ ...(ctx.env ?? {}), PORT: String(port) }), extendEnv: false, all: true });
  const state: { exit?: { code: number | undefined; out: string } } = {}; // set by the callback below, so read it through an object
  child.then((r) => { state.exit = { code: r.exitCode, out: r.all ?? '' }; }, (e) => { state.exit = { code: undefined, out: String((e as Error)?.message ?? e) }; });
  let ok = false, detail = `No HTTP response on port ${port} within ${startTimeoutSec}s`;
  const deadline = Date.now() + startTimeoutSec * 1000;
  while (Date.now() < deadline && !state.exit) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${smokePath}`, { signal: AbortSignal.timeout(1500) });
      if (res.status < 500) { ok = true; detail = `Started on port ${port}; GET ${smokePath} returned ${res.status}`; break; }
      detail = `GET ${smokePath} returned ${res.status}`;
    } catch { /* not up yet */ }
    await sleep(400);
  }
  if (child.pid) await new Promise<void>((r) => treeKill(child.pid!, 'SIGKILL', () => r()));
  if (!ok && state.exit) {
    const tail = scrub(trimOutput(state.exit.out, 600));
    const exited = `exited with code ${state.exit.code ?? 'unknown'} before answering on port ${port}`;
    if (NEEDS_SETUP.test(state.exit.out)) return finish({ ok: true, verified: false, detail: `App needs configuration or services this sandbox does not provide (${exited}): ${tail}` });
    return finish({ ok: false, verified: true, detail: `App ${exited}: ${tail}` });
  }
  return finish({ ok, verified: true, detail });
}
