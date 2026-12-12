import { execa } from 'execa';
import { createServer } from 'node:net';
import treeKill from 'tree-kill';
import { childEnv } from './env';
import { scrub } from '../util/scrub';
import { sleep, trimOutput } from '../util/text';

export const freePort = (): Promise<number> => new Promise((res, rej) => {
  const s = createServer(); s.once('error', rej);
  s.listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => res(p)); });
});

export interface AppStart { cwd: string; command: string; env?: Record<string, string>; smokePath: string; startTimeoutSec: number }

/**
 * Start the app, wait until it answers, run `fn` with its base url, then stop it (the whole process tree).
 * Never throws for a failed start: `started` is false and `detail` says why (output is scrubbed).
 */
export async function withApp<T>(o: AppStart, fn: (baseUrl: string) => Promise<T>): Promise<{ started: boolean; detail: string; value?: T }> {
  const port = await freePort();
  const child = execa(o.command, { cwd: o.cwd, shell: true, reject: false, env: childEnv({ ...(o.env ?? {}), PORT: String(port) }), extendEnv: false, all: true });
  const state: { exit?: { code: number | undefined; out: string } } = {};
  child.then((r) => { state.exit = { code: r.exitCode, out: r.all ?? '' }; }, (e) => { state.exit = { code: undefined, out: String((e as Error)?.message ?? e) }; });
  let up = false, detail = `No HTTP response on port ${port} within ${o.startTimeoutSec}s`;
  const deadline = Date.now() + o.startTimeoutSec * 1000;
  while (Date.now() < deadline && !state.exit) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${o.smokePath}`, { signal: AbortSignal.timeout(1500) });
      if (res.status < 500) { up = true; detail = `Started on port ${port}`; break; }
      detail = `GET ${o.smokePath} returned ${res.status}`;
    } catch { /* not up yet */ }
    await sleep(300);
  }
  try {
    if (up) return { started: true, detail, value: await fn(`http://127.0.0.1:${port}`) };
    if (state.exit) detail = `App exited with code ${state.exit.code ?? 'unknown'} before answering on port ${port}: ${scrub(trimOutput(state.exit.out, 600))}`;
    return { started: false, detail };
  } finally {
    if (child.pid) await new Promise<void>((r) => treeKill(child.pid!, 'SIGKILL', () => r()));
  }
}
