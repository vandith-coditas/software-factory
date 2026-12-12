import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import type { Factory } from '../factory';
import { Reporter } from '../reporter/reporter';
import { createApp } from './app';

export async function startServer(f: Factory, opts: { port: number; uiDir?: string; autoResume?: boolean }) {
  const token = randomBytes(16).toString('hex');
  f.runner.recover(); // runs left "running" by a crash become "interrupted"
  const reporter = new Reporter({ store: f.store, bus: f.bus, config: f.config, artifacts: f.artifacts, onlyNewTickets: true, log: (l) => console.log(`${new Date().toLocaleTimeString()} ${l}`) });
  const app = createApp(f, { token, uiDir: opts.uiDir, reporterUnauthorized: () => reporter.unauthorized });
  const server = serve({ fetch: app.fetch, port: opts.port, hostname: '127.0.0.1' });
  writeFileSync(join(f.stateDir, 'server.json'), JSON.stringify({ port: opts.port, token }));
  reporter.start();
  if (opts.autoResume !== false) {
    for (const r of f.store.listRuns().filter((x) => x.status === 'interrupted')) {
      f.bus.emit(r.id, 'run.auto_resumed', {});
      void f.runner.execute(r.id).catch(() => {});
    }
  }
  void f.scheduler.tick(); // pick up tickets that were waiting when the server stopped
  return { token, url: `http://127.0.0.1:${opts.port}/?token=${token}`, close: () => { reporter.stop(); server.close(); } };
}
