import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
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
import { planReviewFixes } from '../src/stages/reviewFix';
import type { StageContext } from '../src/stages/context';
import type { Plan, Review } from '../src/schemas';

let fake: FakeBackend, ctx: StageContext;
const review = (findings: Review['findings']): Review => ({ gates: [], findings, passed: true });
const plan: Plan = { tasks: [{ id: 't1', title: 'Add hide', description: 'd', files: ['src/file.service.ts'], dependsOn: [], test: 'test/file.test.ts', acceptance: 'a', status: 'done' }] };
const warn = (message: string, file = 'src/file.service.ts') => ({ kind: 'security' as const, severity: 'warn' as const, file, message });

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'rfix-'));
  const config = new ConfigService({ dir, env: {} });
  const store = new Store(join(dir, 'f.db')); const run = store.createRun({ repo: '', requirement: 'r', workdir: dir, branch: 'b' });
  fake = new FakeBackend();
  const router = new Router({ config, backend: fake, meter: new Meter(store), limiter: new RateLimiter(() => undefined, Date.now, async () => {}), caps: new CapabilityStore(), sleep: async () => {} });
  ctx = { runId: run.id, workdir: dir, requirement: 'r', llm: router.for(run.id), artifacts: new ArtifactStore(dir), bus: new EventBus(store), store, config, knowledge: new Knowledge(dir, '/none') };
});

describe('planReviewFixes', () => {
  it('REVIEW FOCUS 4: info findings never start a round and cost no model call', async () => {
    // nothing is queued: a model call would throw
    const r = await planReviewFixes(ctx, review([{ kind: 'security', severity: 'info', message: 'logs the error object' }]), plan, 1);
    expect(r).toEqual({ tasks: [], skipped: [] });
  });
  it('turns a warn finding into a pending fix task with a round-scoped id', async () => {
    fake.queueObject({ tasks: [{ title: 'Filter hidden files on read', description: 'getFiles must hide files the caller does not own', files: ['src/file.service.ts'], test: 'test/file.test.ts', acceptance: 'non-owner does not see hidden files' }], skipped: [] });
    const r = await planReviewFixes(ctx, review([warn('getFiles still returns hidden files')]), plan, 1);
    expect(r.tasks).toHaveLength(1);
    expect(r.tasks[0]).toMatchObject({ id: 'rf1-1', status: 'pending', dependsOn: [], files: ['src/file.service.ts'], test: 'test/file.test.ts' });
    expect(ctx.store.listEvents(ctx.runId).some((e) => e.type === 'review.fix_planned' && e.data.tasks === 1)).toBe(true);
  });
  it('REVIEW FOCUS 1: findings the planner calls unactionable become skipped, and no task is built', async () => {
    fake.queueObject({ tasks: [], skipped: [{ finding: 'The PATCH route is not visible in the diff', reason: 'the diff was truncated; nothing concrete to change' }] });
    const r = await planReviewFixes(ctx, review([warn('The PATCH route is not visible in the diff (the diff was truncated), so the review cannot confirm')]), plan, 1);
    expect(r.tasks).toEqual([]);
    expect(r.skipped).toHaveLength(1);
  });
  it('falls back to the last known test file when the planner gives none', async () => {
    fake.queueObject({ tasks: [{ title: 'Validate hidden', description: 'x', files: [], test: '', acceptance: 'rejects non-boolean' }], skipped: [] });
    const r = await planReviewFixes(ctx, review([warn('hidden is not validated')]), plan, 2);
    expect(r.tasks[0]).toMatchObject({ id: 'rf2-1', test: 'test/file.test.ts' });
  });
  it('REVIEW FOCUS 4: sends at most 8 findings, and never more tasks than that', async () => {
    const many = Array.from({ length: 12 }, (_, i) => warn(`problem ${i}`));
    fake.queueObject({ tasks: Array.from({ length: 12 }, (_, i) => ({ title: `fix ${i}`, description: 'd', files: [], test: 't', acceptance: 'a' })), skipped: [] });
    const r = await planReviewFixes(ctx, review(many), plan, 1);
    expect(r.tasks.length).toBeLessThanOrEqual(8);
  });
});

import { nextReviewFixRound } from '../src/stages/reviewFix';
describe('nextReviewFixRound', () => {
  const t = (id: string) => ({ id }) as any;
  it('is 1 for a fresh plan and moves past rounds already in the plan (a resumed run)', () => {
    expect(nextReviewFixRound({ tasks: [t('t1'), t('t2')] } as any)).toBe(1);
    expect(nextReviewFixRound({ tasks: [t('t1'), t('rf1-1'), t('rf1-2-fix1')] } as any)).toBe(2);
    expect(nextReviewFixRound({ tasks: [t('rf2-1'), t('rf1-1')] } as any)).toBe(3);
  });
});
