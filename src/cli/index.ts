import 'dotenv/config';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { createFactory } from '../factory';
import { startServer } from '../server';
import { sleep } from '../util/text';
import { CliClient, parseModelSpec, readServerInfo } from './client';

const program = new Command().name('factory').description('Software factory').option('--state <dir>', 'state directory', './.factory-state');
const stateDir = () => resolve(program.opts().state);
const client = () => new CliClient(readServerInfo(stateDir()));
const out = (v: unknown) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
const act = (fn: (...a: any[]) => Promise<void>) => async (...a: any[]) => { try { await fn(...a); } catch (e) { console.error(`error: ${(e as Error).message}`); process.exitCode = 1; } };

program.command('serve').description('start the factory server and UI').option('--port <n>', 'port', '4317').option('--no-resume', 'do not auto-resume interrupted runs')
  .action(act(async (o) => {
    const f = createFactory({ stateDir: stateDir(), configDir: process.cwd() });
    const uiDir = join(process.cwd(), 'ui', 'dist');
    const s = await startServer(f, { port: Number(o.port), uiDir: existsSync(uiDir) ? uiDir : undefined, autoResume: o.resume });
    console.log(`Factory running. Open: ${s.url}`);
    console.log(existsSync(uiDir) ? '' : 'UI not built: run "npm run ui:build", or "npm run ui:dev" for development.');
  }));

program.command('run <repo> <requirement...>').description('start a run').action(act(async (repo, req) => out(await client().request('POST', '/api/runs', { repo: resolve(repo), requirement: req.join(' ') }))));
program.command('status [runId]').description('list runs, or show one').action(act(async (id) => {
  const c = client();
  if (!id) return out((await c.request('GET', '/api/runs')).map((r: any) => `${r.id}  ${r.status.padEnd(22)} ${r.stage.padEnd(9)} ${r.requirement.slice(0, 60)}`).join('\n'));
  const d = await c.request('GET', `/api/runs/${id}`);
  out({ status: d.run.status, stage: d.run.stage, tokens: d.meter, humanInputs: d.humanInputs.length, assumptions: d.assumptions.length, escalations: d.escalations, report: d.report });
}));
program.command('watch <runId>').description('follow events until the run finishes').action(act(async (id) => {
  const c = client(); let after = 0;
  for (;;) {
    const events = await c.request('GET', `/api/runs/${id}/events?after=${after}`);
    for (const e of events) { after = e.id; console.log(`${new Date(e.ts).toLocaleTimeString()}  ${e.type}  ${JSON.stringify(e.data).slice(0, 140)}`); }
    const run = (await c.request('GET', `/api/runs/${id}`)).run;
    if (!['queued', 'running'].includes(run.status)) return console.log(`finished: ${run.status}`);
    await sleep(1500);
  }
}));
program.command('change <runId> <text...>').action(act(async (id, text) => out(await client().request('POST', `/api/runs/${id}/change`, { text: text.join(' ') }))));
program.command('resume <runId>').action(act(async (id) => out(await client().request('POST', `/api/runs/${id}/resume`))));
program.command('answer <escalationId> <runId> <text...>').action(act(async (eid, runId, text) => out(await client().request('POST', `/api/escalations/${eid}/answer`, { runId, answer: text.join(' ') }))));

const model = program.command('model');
model.command('set <role> <spec>').description('switch a role to provider:model, live').action(act(async (role, spec) => out(await client().request('PUT', `/api/models/${role}`, parseModelSpec(spec)))));
const provider = program.command('provider');
provider.command('add <name>').requiredOption('--base-url <url>').option('--key-env <var>').option('--key <value>')
  .action(act(async (name, o) => out(await client().request('PUT', `/api/providers/${name}`, { baseUrl: o.baseUrl, apiKeyEnv: o.keyEnv, apiKey: o.key }))));
provider.command('models <name>').action(act(async (name) => out((await client().request('GET', `/api/providers/${name}/models`)).models.join('\n'))));

const project = program.command('project');
project.command('add <repo>').description('add a repository as a project; --fork forks it on GitHub first and works only on the fork')
  .option('--fork', 'fork on GitHub with your gh login, then use the fork').option('--env-file <file>', 'a .env file for the project (tests, builder commands, the app)')
  .action(act(async (repo, o) => out(await client().request('POST', '/api/projects', { repo, ...(o.fork ? { fork: true } : {}), ...(o.envFile ? { env: readFileSync(resolve(o.envFile), 'utf8') } : {}) }))));
project.command('list').description('projects and their ticket counts').action(act(async () => out(await client().request('GET', '/api/projects'))));
project.command('ticket <projectId> <title...>').description('create a ticket; the scheduler builds it (add --amend to change the running ticket instead)')
  .option('--details <text>', 'longer description').option('--amend', 'amend the running ticket')
  .action(act(async (id, title, o) => out(await client().request('POST', `/api/projects/${id}/tickets`, { title: title.join(' '), description: o.details ?? '', amend: Boolean(o.amend) }))));
program.command('preset <name>').description('shared-qwen: point every role at one OpenAI-compatible endpoint')
  .requiredOption('--base-url <url>').requiredOption('--model <id>').option('--key <value>').option('--context <tokens>', 'context window', '32000')
  .action(act(async (name, o) => { if (name !== 'shared-qwen') throw new Error('Unknown preset. Available: shared-qwen'); out(await client().request('POST', '/api/presets/shared-qwen', { baseUrl: o.baseUrl, model: o.model, contextTokens: Number(o.context), ...(o.key ? { apiKey: o.key } : {}) })); }));

await program.parseAsync();
