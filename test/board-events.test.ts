import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../src/config/service';
import { Store } from '../src/store/store';
import { ArtifactStore } from '../src/store/artifacts';
import { EventBus, Meter } from '../src/events/bus';
import { RateLimiter } from '../src/llm/limiter';
import { FakeBackend } from '../src/llm/fake';
import { CapabilityStore } from '../src/llm/caps';
import { Router } from '../src/llm/router';
import { Knowledge } from '../src/knowledge/knowledge';
import { git } from '../src/tools/git';
import { parseTestCounts, runVerify } from '../src/stages/verify';
import { stationOf, summariseTool } from '../src/board/events';
import { executeTask } from '../src/stages/taskLoop';
import type { StageContext } from '../src/stages/context';
import type { Conventions, Task } from '../src/schemas';

let dir: string, work: string, fake: FakeBackend, ctx: StageContext;
const task: Task = { id: 't1', title: 'Add greet', description: 'Create greet()', files: ['src/greet.js'], dependsOn: [], test: 'test/greet.test.js', acceptance: 'greet works', status: 'pending' };
const conv = (cmds: Conventions['commands']): Conventions => ({ stack: [], packageManager: 'npm', commands: cmds, standardsDocs: [], standardsSummary: '', testLayout: '', packs: [], notes: [] });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tl-')); work = join(dir, 'work'); mkdirSync(work);
  writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node --test' } }));
  await git(work, ['init', '-q']); await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'init']);
  const config = new ConfigService({ dir, env: {} });
  const store = new Store(join(dir, 'f.db')); const run = store.createRun({ repo: '', requirement: 'r', workdir: work, branch: 'b' });
  fake = new FakeBackend();
  const bus = new EventBus(store);
  const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, async () => {}), caps: new CapabilityStore(), sleep: async () => {} });
  ctx = { runId: run.id, workdir: work, requirement: 'r', llm: router.for(run.id), artifacts: new ArtifactStore(dir), bus, store, config, knowledge: new Knowledge(work, '/none') };
});

const writeGood = async (req: any) => {
  await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'src/greet.js', content: 'exports.greet = (n) => `hi ${n}`;' });
  await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'test/greet.test.js', content: "const t=require('node:test');const a=require('node:assert');t('g',()=>a.equal(require('../src/greet').greet('x'),'hi x'));" });
  return 'DONE';
};
const writeBad = async (req: any) => {
  await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'test/bad.test.js', content: "require('node:test')('b',()=>{throw new Error('nope')});" });
  return 'DONE';
};

const phases = () => ctx.store.listEvents(ctx.runId).filter((e) => e.type === 'task.phase').map((e) => [e.data.phase, e.data.attempt, e.data.agent]);

describe('stationOf', () => {
  it('maps engine stages to the slide vocabulary', () => {
    expect(stationOf('verify')).toBe('test'); expect(stationOf('feedback')).toBe('build'); expect(stationOf('finished')).toBe('done');
    expect(stationOf('discover')).toBe('discover'); expect(stationOf('whatever')).toBe('build');
  });
});

describe('summariseTool', () => {
  it('is one short line per tool', () => {
    expect(summariseTool('write_file', { path: 'src/math.js', content: 'x'.repeat(5000) })).toBe('wrote src/math.js');
    expect(summariseTool('run_command', { command: 'npm test' })).toBe('ran npm test');
    expect(summariseTool('read_file', { path: 'a.js' })).toBe('read a.js');
    expect(summariseTool('run_command', { command: 'x'.repeat(500) }).length).toBeLessThanOrEqual(100);
  });
});

describe('task.phase from the task loop', () => {
  it('goes building, committing, verifying for a first-attempt pass', async () => {
    fake.queueAgent(writeGood);
    await executeTask(ctx, task, conv({ test: 'npm test' }), 'map');
    expect(phases()).toEqual([['building', 1, 'builder'], ['committing', 1, 'builder'], ['verifying', 1, 'tester']]);
  });
  it('goes fixing on the second attempt', async () => {
    fake.queueAgent(writeBad);
    fake.queueAgent(async (req: any) => { await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'test/bad.test.js', content: "require('node:test')('b',()=>{});" }); return 'DONE'; });
    await executeTask(ctx, task, conv({ test: 'npm test' }), 'map');
    expect(phases().map((p) => p[0])).toEqual(['building', 'committing', 'verifying', 'fixing', 'committing', 'verifying']);
    expect(phases()[3]).toEqual(['fixing', 2, 'builder']);
  });
});

describe('agent.step', () => {
  it('records a one-line summary for each write the builder makes', async () => {
    fake.queueAgent(writeGood);
    await executeTask(ctx, task, conv({ test: 'npm test' }), 'map');
    const steps = ctx.store.listEvents(ctx.runId).filter((e) => e.type === 'agent.step').map((e) => e.data.summary);
    expect(steps).toContain('wrote src/greet.js'); expect(steps).toContain('wrote test/greet.test.js');
  });
  it('scrubs secrets out of a summary', async () => {
    const { registerSecret } = await import('../src/util/scrub');
    registerSecret('gsk_supersecretkey_1234567890');
    const leak = async (req: any) => { await req.tools.find((t: any) => t.name === 'run_command').execute({ command: 'npm test gsk_supersecretkey_1234567890' }).catch(() => {}); return 'DONE'; };
    for (let i = 0; i < 5; i++) fake.queueAgent(leak);
    await executeTask(ctx, task, conv({ test: 'npm test' }), 'map');
    expect(JSON.stringify(ctx.store.listEvents(ctx.runId))).not.toContain('gsk_supersecretkey_1234567890');
  });
});
