import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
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
import { git, headSha } from '../src/tools/git';
import { buildTask, packPrompt } from '../src/stages/build';
import { runPlan } from '../src/stages/plan';
import { runReview } from '../src/stages/review';
import { executeTask } from '../src/stages/taskLoop';
import type { StageContext } from '../src/stages/context';
import type { Conventions, Task } from '../src/schemas';
import type { SkillSources } from '../src/skills';

const w = (p: string, t: string) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, t); };
const conv = (packs: string[] = ['standards']): Conventions => ({ stack: [], packageManager: 'npm', commands: { test: 'npm test' }, standardsDocs: [], standardsSummary: '', testLayout: '', packs, notes: [] });
const uiTask: Task = { id: 't1', title: 'Add a confirm dialog', description: 'Confirm deleting a user with a Dialog', files: ['apps/frontend/src/Confirm.tsx'], dependsOn: [], test: 'x.test.tsx', acceptance: 'a', status: 'pending' };
const apiTask: Task = { ...uiTask, id: 't2', title: 'Add profile_image_url column', description: 'migration', files: ['apps/backend/src/User.ts'] };

let dir: string, work: string, fake: FakeBackend, ctx: StageContext, skills: SkillSources;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'dw-')); work = join(dir, 'work'); mkdirSync(work);
  const agents = join(dir, 'agents');
  w(join(agents, 'global.md'), 'GLOBAL RULES'); w(join(agents, 'rules.md'), 'SUNSET RULES');
  for (const c of ['dialog', 'table']) w(join(agents, 'components', `${c}.md`), `# ${c} doc`);
  skills = { sunsetDir: agents, missing: [] };
  writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node --test' } }));
  await git(work, ['init', '-q']); await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'init']);
  const config = new ConfigService({ dir, env: {} });
  config.patch({ gates: { disabled: ['design-detector', 'repo-checks'] } } as any);
  const store = new Store(join(dir, 'f.db')); const run = store.createRun({ repo: '', requirement: 'r', workdir: work, branch: 'b' });
  fake = new FakeBackend();
  const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, async () => {}), caps: new CapabilityStore(), sleep: async () => {} });
  ctx = { runId: run.id, workdir: work, requirement: 'r', llm: router.for(run.id), artifacts: new ArtifactStore(dir), bus: new EventBus(store), store, config, knowledge: new Knowledge(work, '/none'), skills };
});

describe('builder design context', () => {
  it('a UI task gets the core rules and the docs of the components it needs', () => {
    const p = packPrompt(ctx, uiTask, conv(), 'map');
    expect(p).toContain('GLOBAL RULES'); expect(p).toContain('# dialog doc'); expect(p).not.toContain('# table doc');
  });
  it('the planner\'s component list picks the docs', () => {
    expect(packPrompt(ctx, { ...uiTask, title: 'Show rows', description: 'list', components: ['Table'] }, conv(), 'map')).toContain('# table doc');
  });
  it('a backend task pays nothing', () => { expect(packPrompt(ctx, apiTask, conv(), 'map')).not.toContain('GLOBAL RULES'); });
  it('a task over its token budget keeps only the core rules', () => {
    const p = packPrompt(ctx, uiTask, conv(), 'map', undefined, true);
    expect(p).toContain('SUNSET RULES'); expect(p).not.toContain('# dialog doc');
  });
  it('a missing install is skipped quietly', () => {
    ctx.skills = { missing: ['Sunset agent docs', 'impeccable craft rules', 'ui-ux-pro-max guidelines'] };
    expect(packPrompt(ctx, uiTask, conv(), 'map')).not.toContain('Design guidance');
  });
  it('a UI task can call read_skill_doc; a backend task cannot', async () => {
    const names: string[][] = [];
    fake.queueAgent(async (req: any) => { names.push(req.tools.map((t: any) => t.name)); return req.tools.find((t: any) => t.name === 'read_skill_doc')?.execute({ name: 'table' }) ?? 'none'; });
    fake.queueAgent(async (req: any) => { names.push(req.tools.map((t: any) => t.name)); return 'DONE'; });
    await buildTask(ctx, uiTask, conv(), 'map'); await buildTask(ctx, apiTask, conv(), 'map');
    expect(names[0]).toContain('read_skill_doc'); expect(names[1]).not.toContain('read_skill_doc');
  });
  it('read_skill_doc returns the doc text', async () => {
    let out = '';
    fake.queueAgent(async (req: any) => { out = await req.tools.find((t: any) => t.name === 'read_skill_doc').execute({ name: 'table' }); return 'DONE'; });
    await buildTask(ctx, uiTask, conv(), 'map');
    expect(out).toBe('# table doc');
  });
});

describe('planner design context', () => {
  const plannerCtx = (seen: string[], packs: string[]) => ({ ...ctx, llm: { object: async (_r: string, req: { prompt: string }) => { seen.push(req.prompt); return { data: { tasks: [{ id: 't1', title: 't', description: 'd', files: ['a.ts'], dependsOn: [], test: 't', acceptance: 'a', components: ['dialog'] }] }, usage: { inputTokens: 1, outputTokens: 1 } }; } } as any, bus: { emit() {} } as any, artifacts: { write() {} } as any, ...{ packs } });
  it('sees the Sunset rules and the component names when the project uses Sunset', async () => {
    const seen: string[] = [];
    const plan = await runPlan(plannerCtx(seen, ['standards']) as any, { goal: 'g' } as any, conv(), 'map');
    expect(seen[0]).toContain('SUNSET RULES'); expect(seen[0]).toContain('dialog, table');
    expect(plan.tasks[0].components).toEqual(['dialog']);
  });
  it('is unchanged for a project without Sunset', async () => {
    const seen: string[] = [];
    await runPlan(plannerCtx(seen, []) as any, { goal: 'g' } as any, conv([]), 'map');
    expect(seen[0]).not.toContain('SUNSET RULES');
  });
});

describe('reviewer design context', () => {
  it('checks UI changes against the design rules', async () => {
    const base = await headSha(work);
    w(join(work, 'apps/frontend/src/Confirm.tsx'), 'export const C = () => <Dialog />;\n');
    await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'ui']);
    for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
    await runReview(ctx, conv(), base);
    const standards = fake.calls.filter((c) => c.kind === 'object').map((c) => c.prompt ?? '').find((p) => p.startsWith('Rules:')) ?? '';
    expect(standards).toContain('SUNSET RULES'); expect(standards).toContain('# dialog doc');
  });
  it('adds nothing for a change with no UI files', async () => {
    const base = await headSha(work);
    w(join(work, 'src/api.ts'), 'export const x = 1;\n');
    await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'api']);
    for (let i = 0; i < 3; i++) fake.queueObject({ findings: [] });
    await runReview(ctx, conv(), base);
    expect(fake.calls.filter((c) => c.kind === 'object').some((c) => (c.prompt ?? '').includes('SUNSET RULES'))).toBe(false);
  });
});

describe('UI task token budget', () => {
  it('uses the larger UI budget before warning', async () => {
    ctx.config.patch({ limits: { maxTaskTokens: 100, maxUiTaskTokens: 100000, maxBuildRetries: 1 } });
    fake.usage = { inputTokens: 80, outputTokens: 0 } as any;
    const bad = async (req: any) => { await req.tools.find((t: any) => t.name === 'write_file').execute({ path: 'test/b.test.js', content: "require('node:test')('b',()=>{throw new Error('x')});" }); return 'DONE'; };
    fake.queueAgent(bad); fake.queueAgent(bad);
    await executeTask(ctx, uiTask, conv(), 'map');
    expect(ctx.store.listEvents(ctx.runId).some((e: any) => e.type === 'task.budget_warning')).toBe(false);
  });
});
