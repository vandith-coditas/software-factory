import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sunsetPropsGate } from '../src/packs/standards';
import { buildGates } from '../src/packs';
import { Knowledge } from '../src/knowledge/knowledge';
import { ConfigService } from '../src/config/service';
import { Store } from '../src/store/store';
import { ArtifactStore } from '../src/store/artifacts';
import { EventBus, Meter } from '../src/events/bus';
import { RateLimiter } from '../src/llm/limiter';
import { FakeBackend } from '../src/llm/fake';
import { CapabilityStore } from '../src/llm/caps';
import { Router } from '../src/llm/router';
import { git, headSha } from '../src/tools/git';
import { runReview } from '../src/stages/review';
import { packPrompt } from '../src/stages/build';
import type { StageContext } from '../src/stages/context';
import type { Conventions, Task } from '../src/schemas';

let root: string;
const put = (p: string, c: string) => { const f = join(root, p); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, c); };
const conv = (over: Partial<Conventions> = {}): Conventions => ({ stack: [], packageManager: 'npm', commands: {}, standardsDocs: [], standardsSummary: '', testLayout: '', packs: [], notes: [], ...over });
const gctx = (changed: string[]) => ({ workdir: root, changed, conventions: conv({ packs: ['standards'] }), timeoutSec: 20 });
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'std-')); });

describe('sunset-props gate', () => {
  it('flags className, style, asChild and render on Sunset components, including aliases and multi-line tags', async () => {
    put('src/A.tsx', `import { Button, Card as Panel } from '@acme/sunset-ui';
export const A = () => (<div>
  <Button className="x">a</Button>
  <Panel
    size="sm"
    style={{ color: 'red' }}
  >b</Panel>
  <Button asChild><a href="/">c</a></Button>
</div>);`);
    const r = await sunsetPropsGate.run(gctx(['src/A.tsx']));
    expect(r.passed).toBe(false); expect(r.blocking).toBe(false);
    expect(r.detail).toContain('src/A.tsx:3 Button className');
    expect(r.detail).toContain('src/A.tsx:6 Card style');
    expect(r.detail).toContain('Button asChild');
  });
  it('allows style on plain elements, local components and inside other props', async () => {
    put('src/B.tsx', `import { Button } from '@acme/sunset-ui';
import { Card } from './Card';
export const B = () => (<div style={{ gap: 4 }}>
  <Card style={{ x: 1 }} />
  <Button onClick={() => fn({ style: 1, className: 'k' })}>ok</Button>
  <span className="s">t</span>
</div>);`);
    expect((await sunsetPropsGate.run(gctx(['src/B.tsx']))).passed).toBe(true);
  });
  it('ignores files with no Sunset import, and is part of the standards pack', async () => {
    put('src/C.tsx', `export const C = () => <Button style={{}} />;`);
    expect((await sunsetPropsGate.run(gctx(['src/C.tsx']))).passed).toBe(true);
    expect(buildGates(conv({ packs: ['standards'] }), []).map((g) => g.name)).toContain('sunset-props');
  });
});

describe('repo rules (.factory/rules.md)', () => {
  it('are read from the target repo and clipped, and are empty when absent', () => {
    expect(new Knowledge(root, '/none').repoRules(500)).toBe('');
    put('.factory/rules.md', '# Rules\n- Use named exports only.\n' + 'x'.repeat(5000));
    const r = new Knowledge(root, '/none').repoRules(500);
    expect(r).toContain('Use named exports only'); expect(r.length).toBeLessThanOrEqual(500);
  });
  it('also read from apps/*/.factory/rules.md', () => {
    put('apps/web/.factory/rules.md', '- Prefix hooks with use.');
    expect(new Knowledge(root, '/none').repoRules(500)).toContain('Prefix hooks');
  });
  it('are put in the builder prompt as mandatory', () => {
    put('.factory/rules.md', '- Use named exports only.');
    const config = new ConfigService({ dir: mkdtempSync(join(tmpdir(), 'bp-')), env: {} });
    const task: Task = { id: 't1', title: 'T', description: 'D', files: [], dependsOn: [], test: 't', acceptance: 'a', status: 'pending' };
    const c = { config, knowledge: new Knowledge(root, '/none'), store: { escalationAnswer: () => undefined }, runId: 'r' } as any;
    const p = packPrompt(c, task, conv(), 'map');
    expect(p).toContain('Repo rules'); expect(p).toContain('Use named exports only');
  });
});

describe('review standards pass', () => {
  let work: string, fake: FakeBackend, ctx: StageContext, base: string;
  beforeEach(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rvs-')); work = join(dir, 'work'); mkdirSync(work);
    writeFileSync(join(work, 'a.txt'), '1');
    await git(work, ['init', '-q']); await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'init']);
    base = await headSha(work);
    mkdirSync(join(work, '.factory'), { recursive: true }); writeFileSync(join(work, '.factory/rules.md'), '- Use named exports only.');
    writeFileSync(join(work, 'b.ts'), 'export default 1'); await git(work, ['add', '-A']); await git(work, ['commit', '-q', '-m', 'b']);
    const config = new ConfigService({ dir, env: {} });
    const store = new Store(join(dir, 'f.db')); const run = store.createRun({ repo: '', requirement: 'r', workdir: work, branch: 'b' });
    fake = new FakeBackend();
    const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, async () => {}), caps: new CapabilityStore(), sleep: async () => {} });
    ctx = { runId: run.id, workdir: work, requirement: 'r', llm: router.for(run.id), artifacts: new ArtifactStore(dir), bus: new EventBus(store), store, config, knowledge: new Knowledge(work, '/none') };
  });
  it('checks the diff against the repo rules and never blocks on its own', async () => {
    fake.queueObject({ findings: [] }); fake.queueObject({ findings: [] });
    fake.queueObject({ findings: [{ severity: 'blocker', file: 'b.ts', message: 'Rule "Use named exports only": b.ts uses a default export' }] });
    const r = await runReview(ctx, conv(), base);
    expect(r.findings.map((f) => f.kind)).toEqual(['standards']);
    expect(r.findings[0].severity).toBe('warn');
    expect(r.passed).toBe(true);
    const prompt = String(fake.calls.filter((c) => c.kind === 'object')[2].prompt ?? JSON.stringify(fake.calls[2]));
    expect(prompt).toContain('Use named exports only');
  });
  it('is skipped, not fatal, when the model cannot answer it', async () => {
    fake.queueObject({ findings: [] }); fake.queueObject({ findings: [] }); // no answer queued for the third call
    const r = await runReview(ctx, conv(), base);
    expect(r.passed).toBe(true); expect(r.findings).toEqual([]);
    expect(ctx.store.listEvents(ctx.runId).map((e) => e.type)).toContain('review.standards_skipped');
  });
});
