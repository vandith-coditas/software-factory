import { describe, it, expect } from 'vitest';
import { PlanSchema, SpecSchema, ConventionsSchema } from '../src/schemas';

describe('schemas', () => {
  it('defaults task status to pending', () => {
    const p = PlanSchema.parse({ tasks: [{ id: 't1', title: 'a', description: 'b', files: [], dependsOn: [], test: 't', acceptance: 'ok' }] });
    expect(p.tasks[0].status).toBe('pending');
  });
  it('rejects a plan without tasks array', () => {
    expect(() => PlanSchema.parse({})).toThrow();
  });
  it('spec requires acceptance criteria array', () => {
    expect(() => SpecSchema.parse({ goal: 'g' })).toThrow();
  });
  it('conventions allows missing commands', () => {
    const c = ConventionsSchema.parse({ stack: [], packageManager: 'none', commands: {}, standardsDocs: [], standardsSummary: '', testLayout: '', packs: [], notes: [] });
    expect(c.commands.test).toBeUndefined();
  });
});
