import { describe, it, expect } from 'vitest';
import { runPlan } from '../src/stages/plan';
import type { Conventions } from '../src/schemas';

const conv: Conventions = { stack: [], packageManager: 'npm', commands: { test: 'npm test' }, standardsDocs: [], standardsSummary: '', testLayout: '', packs: [], notes: [] };
const task = { id: 't1', title: 'Add multiply', description: 'd', files: ['src/math.js'], dependsOn: [], test: 'test/math.test.js', acceptance: 'a' };

describe('planner instructions', () => {
  it('forbid tasks the build loop cannot complete: no-change, verify-only, intentionally failing tests', async () => {
    const seen: string[] = [];
    const ctx = { runId: 'r', bus: { emit() {} }, artifacts: { write() {} },
      llm: { object: async (_role: string, req: { system: string; prompt: string }) => { seen.push(`${req.system}\n${req.prompt}`); return { data: { tasks: [task] }, usage: { inputTokens: 1, outputTokens: 1 } }; } } } as any;
    await runPlan(ctx, { goal: 'g' } as any, conv, 'map');
    const p = seen[0];
    expect(p).toMatch(/must change at least one file/i);
    expect(p).toMatch(/no baseline|no verification-only|never a task that only runs tests/i);
    expect(p).toMatch(/never add a test that is expected to fail|tests must pass/i);
    expect(p).toMatch(/feature and its test in the same task/i);
  });
});
