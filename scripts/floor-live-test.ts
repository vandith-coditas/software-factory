/**
 * Live check of Factory Floor reporting: a real ticket on a real (throwaway) project, run by the real factory with the
 * real model, reporting to a LOCAL mock Floor that applies the guide's rules. Nothing goes to the real Floor and your
 * saved settings and state are not touched (temp state and config folders).
 * Usage: npx tsx scripts/floor-live-test.ts ["requirement"]
 */
import 'dotenv/config';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { Reporter } from '../src/reporter/reporter';
import { git } from '../src/tools/git';
import { PORT, TOKEN, log, startMock, stopMock } from './mock-floor';

const requirement = process.argv.slice(2).join(' ') || 'Add a multiply(a, b) function next to add in src/math.js, export it, and cover it with a test';
const INTERVAL = 5;
const root = mkdtempSync(join(tmpdir(), 'floor-live-'));
const src = join(root, 'repo');
cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
await git(src, ['init', '-q']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);

// Throwaway config: your models and limits, but the Floor is the local mock and the heartbeat is fast.
const configDir = join(root, 'config'); mkdirSync(configDir, { recursive: true });
for (const f of ['factory.config.json', 'factory.local.json']) if (existsSync(f)) cpSync(f, join(configDir, f));
const localPath = join(configDir, 'factory.local.json');
const local = existsSync(localPath) ? JSON.parse(readFileSync(localPath, 'utf8')) : {};
local.reporter = { url: `http://127.0.0.1:${PORT}/v1/events`, token: TOKEN, intervalSec: INTERVAL };
writeFileSync(localPath, JSON.stringify(local));

await startMock();
const env = { ...process.env, FACTORY_FLOOR_URL: `http://127.0.0.1:${PORT}/v1/events`, FACTORY_FLOOR_TOKEN: TOKEN };
const f = createFactory({ stateDir: join(root, 'state'), configDir, env });
const reporterErrors: string[] = [];
f.bus.subscribe((e) => { if (e.type.startsWith('reporter.')) reporterErrors.push(`${e.type} ${JSON.stringify(e.data).slice(0, 120)}`); if (['task.done', 'task.failed', 'stage.started', 'verify.result', 'run.completed'].includes(e.type)) console.log(`${new Date(e.ts).toLocaleTimeString()}  ${e.type} ${JSON.stringify(e.data).slice(0, 110)}`); });
const reporter = new Reporter({ store: f.store, bus: f.bus, config: f.config, artifacts: f.artifacts });
const t0 = Date.now(); const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sec = (ts?: number) => Math.round(((ts ?? Date.now()) - t0) / 1000);

console.log(`temp folder ${root}\nrequirement: ${requirement}\n`);
reporter.start();

// 1. a project with no ticket: silent
const project = f.store.ensureProject({ name: 'sample-app', repo: src }).project;
await wait((INTERVAL + 2) * 1000);
const beforeTicket = log.length;

// 2. a ticket exists but nothing has started: the team heartbeat
f.store.createItem({ projectId: project.id, kind: 'ticket', title: requirement, description: '' });
await wait((INTERVAL + 2) * 1000);
const idleMsgs = log.slice(beforeTicket);

// 3. the scheduler starts the ticket: a real run
await f.scheduler.tick();
let run = f.store.listRuns().at(-1);
while (!run || !['completed', 'completed_with_issues', 'failed', 'blocked', 'cancelled'].includes(run.status)) {
  if (Date.now() - t0 > 25 * 60_000) { console.log('TIMED OUT after 25 minutes'); break; }
  await wait(3000); run = f.store.listRuns().at(-1);
}
await wait((INTERVAL + 2) * 1000); // one more interval: the idle heartbeat after the run
reporter.stop();

const runId = run?.id ?? '';
const forRun = log.filter((l) => l.runId === runId);
const heartbeats = forRun.filter((l) => l.type === 'heartbeat');
const dones = log.filter((l) => l.type === 'done');
const afterDone = dones.length ? log.slice(log.indexOf(dones[0]!) + 1) : [];
const gaps = heartbeats.slice(1).map((h, i) => ((h.ts ?? 0) - (heartbeats[i]!.ts ?? 0)) / 1000);
const reportPath = join(f.artifacts.dir(runId), 'report.json');
const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : undefined;

console.log('\n--- what the mock Floor received (seconds since start)');
for (const l of log) console.log(`  +${String(sec(l.ts)).padStart(3)}s ${l.reply} ${l.type.padEnd(9)} ${[l.runId && 'run', l.stage && `stage=${l.stage}`, l.status && `status=${l.status}`, l.now && `now="${l.now}"`, l.progress && `progress=${JSON.stringify(l.progress)}`, l.tests && `tests=${JSON.stringify(l.tests)}`, l.links && `links=${Object.keys(l.links as object).join('+')}`].filter(Boolean).join(' ')}${l.problems.length ? '  PROBLEMS: ' + l.problems.join('; ') : ''}`);

const checks: Record<string, boolean> = {
  'no message before a ticket exists': beforeTicket === 0,
  'ticket with no run: stages once, then an idle heartbeat': idleMsgs.some((m) => m.type === 'pipeline') && idleMsgs.some((m) => m.type === 'heartbeat' && !m.runId),
  'the ticket started a real run': Boolean(run),
  'run sent its pipeline once': forRun.filter((l) => l.type === 'pipeline').length === 1,
  'run sent heartbeats while working': heartbeats.length >= 2,
  'heartbeats came about every interval (no gap over 3x)': gaps.every((g) => g <= INTERVAL * 3),
  'every stage was one of the stages': log.every((l) => l.reply !== 400),
  'done sent exactly once, for a finished run': dones.length === 1 && ['completed', 'completed_with_issues'].includes(run?.status ?? ''),
  'nothing but idle heartbeats after done': afterDone.every((l) => l.type === 'heartbeat' && !l.runId && !l.status),
  'no message was refused': log.every((l) => l.reply === 202),
  'no reporter error inside the factory': reporterErrors.length === 0,
};
console.log(`\nRUN ${runId} status=${run?.status} elapsed ${sec()}s  tasks ${report?.tasksDone}/${report?.tasksTotal}  tests ${JSON.stringify(report?.tests)}  tokens ${JSON.stringify(report?.tokens)}`);
if (reporterErrors.length) console.log('reporter errors:', reporterErrors);
console.log(`gaps between run heartbeats (s): ${gaps.join(', ') || 'none'}`);
console.log('\nCHECKS');
for (const [k, v] of Object.entries(checks)) console.log(`  ${v ? 'PASS' : 'FAIL'}  ${k}`);
stopMock();
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
