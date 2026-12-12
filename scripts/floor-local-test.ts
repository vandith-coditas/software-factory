/**
 * Local test of the Factory Floor reporting, no network and nothing real touched.
 * Starts a mock Floor on 127.0.0.1:8787 that checks every message against the reporting guide, copies the factory's
 * saved state to a temp folder, and sends what the real Reporter would send for a real run: team heartbeat, run
 * heartbeats, waiting_on_human, blocked, done. Usage: npx tsx scripts/floor-local-test.ts [runId]
 */
import { cpSync, existsSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ConfigService } from '../src/config/service';
import { Store } from '../src/store/store';
import { EventBus } from '../src/events/bus';
import { ArtifactStore } from '../src/store/artifacts';
import { Reporter } from '../src/reporter/reporter';

import { PORT, TOKEN, log, isFinished, startMock, stopMock } from './mock-floor';

async function main() {
  await startMock();
  const root = resolve('.factory-state');
  const tmp = mkdtempSync(join(tmpdir(), 'floor-test-'));
  for (const f of ['factory.db', 'factory.db-wal', 'factory.db-shm']) if (existsSync(join(root, f))) cpSync(join(root, f), join(tmp, f));
  mkdirSync(join(tmp, 'runs'), { recursive: true });
  const store = new Store(join(tmp, 'factory.db'));
  const wanted = process.argv[2];
  const run = (wanted ? store.getRun(wanted) : undefined) ?? store.listRuns().filter((r) => r.stage !== 'discover' || r.status !== 'queued').pop();
  if (!run) throw new Error('no run in the saved state to test with');
  if (existsSync(join(root, 'runs', run.id))) cpSync(join(root, 'runs', run.id), join(tmp, 'runs', run.id), { recursive: true });

  const config = new ConfigService({ dir: resolve('.'), env: { FACTORY_FLOOR_URL: `http://127.0.0.1:${PORT}/v1/events`, FACTORY_FLOOR_TOKEN: TOKEN, FACTORY_DEPLOY_URL: 'https://app.example.test' } });
  const reporter = new Reporter({ store, bus: new EventBus(store), config, artifacts: new ArtifactStore(tmp) });
  const step = async (title: string, fn: () => Promise<unknown>) => { const from = log.length; await fn(); console.log(`\n== ${title}`); for (const l of log.slice(from)) console.log(`  ${l.reply} ${l.type.padEnd(10)} ${[l.runId && `run=${l.runId}`, l.stage && `stage=${l.stage}`, l.status && `status=${l.status}`, l.now && `now="${l.now}"`, l.progress && `progress=${JSON.stringify(l.progress)}`, l.tests && `tests=${JSON.stringify(l.tests)}`, l.links && `links=${JSON.stringify(l.links)}`].filter(Boolean).join(' ')}${l.problems.length ? '  PROBLEMS: ' + l.problems.join('; ') : ''}`); };

  console.log(`Using run ${run.id} (real data copied to ${tmp}). The real server and .env are not touched.`);
  await step('1. before any run: team heartbeat (needs a project with a ticket)', async () => { console.log(`  team ready: ${reporter.teamReady()}`); await reporter.sendIdle(); await reporter.sendIdle(); });
  store.updateRun(run.id, { status: 'running' });
  await step('2. the run is working: pipeline once, then heartbeats', async () => { await reporter.send(run.id); await reporter.send(run.id); });
  store.updateRun(run.id, { stage: 'build' });
  await step('3. stage changed to build', async () => { await reporter.send(run.id); });
  const esc = store.addEscalation(run.id, { taskId: 't1', kind: 'ambiguity', reason: 'which database?' });
  await step('4. a question for a person is open: waiting_on_human', async () => { await reporter.send(run.id); });
  store.answerEscalation(esc, 'use postgres');
  store.updateRun(run.id, { status: 'failed' });
  await step('5. the run failed: blocked', async () => { await reporter.send(run.id); });
  store.updateRun(run.id, { status: 'completed', stage: 'finished' });
  await step('6. the run completed: done once, never twice', async () => { await reporter.send(run.id); await reporter.send(run.id); });
  await step('7. idle again after the run: heartbeat keeps the tile alive, finish time kept', async () => { await reporter.sendIdle(); });

  const bad = log.filter((l) => l.reply !== 202);
  console.log(`\n${log.length} messages, ${log.length - bad.length} accepted, ${bad.length} refused. Finish time ${isFinished() ? 'is set' : 'was cleared'}.`);
  stopMock();
  process.exit(bad.length ? 1 : 0);
}
main().catch((e) => { console.error(e); stopMock(); process.exit(2); });
