import 'dotenv/config';
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFactory } from '../src/factory';
import { git } from '../src/tools/git';

const requirement = process.argv.slice(2).join(' ') || 'Add a multiply(a, b) function next to add in src/math.js, export it, and cover it with a test';
const root = mkdtempSync(join(tmpdir(), 'factory-smoke-'));
const src = join(root, 'repo');
cpSync(join(process.cwd(), 'fixtures/sample-app'), src, { recursive: true });
await git(src, ['init', '-q']); await git(src, ['add', '-A']); await git(src, ['commit', '-q', '-m', 'init']);

// SMOKE_CLAUDE_MODEL=haiku routes every role through the local Claude CLI (temporary backend) using a throwaway config, leaving your saved settings alone.
let configDir = process.cwd();
if (process.env.SMOKE_CLAUDE_MODEL) {
  configDir = join(root, 'config'); mkdirSync(configDir, { recursive: true });
  const ref = { provider: 'claude', model: process.env.SMOKE_CLAUDE_MODEL };
  writeFileSync(join(configDir, 'factory.local.json'), JSON.stringify({ providers: { claude: { baseUrl: 'claude-cli://local', kind: 'claude-cli' } }, models: { default: ref, planner: ref, builder: ref, reviewer: ref, fast: ref } }));
}
const f = createFactory({ stateDir: join(root, 'state'), configDir });
// Optional: seed the known free-tier limits so the first run does not have to learn them by failing.
const seed = f.config.resolveRole('builder');
if (process.env.SMOKE_TPM) f.caps.patch(seed, { tpm: Number(process.env.SMOKE_TPM) });
if (process.env.SMOKE_ITPM) f.caps.patch(seed, { itpm: Number(process.env.SMOKE_ITPM) });

let rateLimited = 0;
f.bus.subscribe((e) => {
  if (e.type === 'llm.rate_limited') rateLimited++;
  console.log(`${new Date(e.ts).toLocaleTimeString()}  ${e.type}  ${JSON.stringify(e.data).slice(0, 160)}`);
});
const id = await f.runner.createRun({ repo: src, requirement });
console.log(`run ${id}\nrepo ${src}\nstate ${join(root, 'state')}\n`);
const t0 = Date.now();
const run = await f.runner.execute(id).catch((e) => { console.log(`RUN THREW: ${(e as Error).message}`); return f.store.getRun(id)!; });
const reportPath = join(f.artifacts.dir(id), 'report.json');
const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : { commits: [] };

console.log(`\nSTATUS: ${run.status}   elapsed ${Math.round((Date.now() - t0) / 1000)}s   llm.rate_limited events ${rateLimited}`);
console.log(JSON.stringify(report, null, 2));

const rows = f.store.meterByLabel(id);
console.log('\nTOKENS PER STEP (label, input, output, calls)');
for (const r of rows) console.log(`  ${r.label.padEnd(14)} ${String(r.inputTokens).padStart(7)} ${String(r.outputTokens).padStart(7)} ${String(r.calls).padStart(4)}`);
const perTask = rows.filter((r) => r.label.startsWith('build.'));
if (perTask.length) console.log(`  mean build tokens per task attempt-group: ${Math.round(perTask.reduce((n, r) => n + r.inputTokens + r.outputTokens, 0) / perTask.length)}`);

let fixtureTests = false;
try { execSync('npm test', { cwd: run.workdir, stdio: 'pipe' }); fixtureTests = true; } catch { /* stays false */ }
const mathPath = join(run.workdir, 'src/math.js');
const mathSrc = existsSync(mathPath) ? readFileSync(mathPath, 'utf8') : '';
const checks = {
  'status is completed': run.status === 'completed',
  'at least one task committed': (report.commits ?? []).length >= 1,
  'multiply exists in src/math.js': /multiply/.test(mathSrc),
  'fixture tests pass': fixtureTests,
};
console.log('\nGATE');
for (const [k, v] of Object.entries(checks)) console.log(`  ${v ? 'PASS' : 'FAIL'}  ${k}`);
console.log(`GATE ${Object.values(checks).every(Boolean) ? 'PASSED' : 'FAILED'}`);
console.log(`\nInspect the result: git -C "${run.workdir}" log --stat`);
