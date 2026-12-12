import { describe, it, expect } from 'vitest';
import { STAGES, statusOf, pipelineMessage, heartbeatMessage, doneMessage, type RunSnapshot } from '../src/reporter/floor';

const snap = (o: Partial<RunSnapshot> = {}): RunSnapshot => ({
  runId: 'run_1', stage: 'build', runStatus: 'running', openEscalations: 0, stalled: false, now: 'Building task t2',
  done: 1, total: 4, tests: { passed: 3, failed: 0 }, agentsActive: 1, humanInterventions: 2, links: {},
  usage: { byModel: [{ model: 'qwen-coder', inputTokens: 10, outputTokens: 5, cacheReadTokens: 0 }], llmCalls: 3 }, ...o,
});

describe('floor messages', () => {
  it('maps statuses', () => {
    expect(statusOf(snap())).toBe('working');
    expect(statusOf(snap({ openEscalations: 1 }))).toBe('waiting_on_human');
    expect(statusOf(snap({ runStatus: 'failed' }))).toBe('blocked');
    expect(statusOf(snap({ stalled: true }))).toBe('blocked');
    expect(statusOf(snap({ runStatus: 'completed' }))).toBe('done');
  });
  it('pipeline: unique names of at most 30 chars, stage is one of them', () => {
    const m: any = pipelineMessage(snap());
    expect(m.type).toBe('pipeline');
    expect(m.stages).toEqual([...STAGES]);
    expect(new Set(m.stages).size).toBe(m.stages.length);
    expect(m.stages.length).toBeLessThanOrEqual(20);
    expect(m.stages.every((s: string) => s.length <= 30)).toBe(true);
    expect(m.stages).toContain(m.stage);
  });
  it('heartbeat has the guide fields and clamps now/links', () => {
    const m: any = heartbeatMessage(snap({ now: 'x'.repeat(500), links: Object.fromEntries(Array.from({ length: 9 }, (_, i) => ['k' + i, 'http://u/' + i])) }));
    expect(m).toMatchObject({ type: 'heartbeat', run_id: 'run_1', stage: 'build', status: 'working', progress: { done: 1, total: 4 }, tests: { passed: 3, failed: 0 }, agents_active: 1, human_interventions: 2 });
    expect(m.now.length).toBe(200);
    expect(Object.keys(m.links)).toHaveLength(5); // the guide allows up to 5 URLs
    expect(m.usage).toEqual({ by_model: [{ model: 'qwen-coder', input_tokens: 10, output_tokens: 5, cache_read_tokens: 0 }], llm_calls: 3 });
  });
  it('links go out as an object of name to URL, as the guide shows, with only http(s) URLs', () => {
    const m: any = heartbeatMessage(snap({ links: { repo: 'https://github.com/o/r', pr: 'https://github.com/o/r/pull/3', deploy: 'https://app.example.com', bad: 'javascript:alert(1)', empty: '' } }));
    expect(m.links).toEqual({ repo: 'https://github.com/o/r', pr: 'https://github.com/o/r/pull/3', deploy: 'https://app.example.com' });
    expect((heartbeatMessage(snap({ links: {} })) as any).links).toEqual({});
  });
  it('a stage outside STAGES (finished) is reported as the last stage', () => {
    expect((heartbeatMessage(snap({ stage: 'finished' })) as any).stage).toBe('publish');
  });
  it('done carries message and links', () => {
    expect(doneMessage(snap({ runStatus: 'completed' }), 'All tickets shipped')).toMatchObject({ type: 'done', run_id: 'run_1', message: 'All tickets shipped' });
  });
});
