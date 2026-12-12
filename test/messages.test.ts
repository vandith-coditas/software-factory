import { describe, it, expect } from 'vitest';
import { stripReasoning } from '../src/llm/messages';

describe('stripReasoning', () => {
  it('removes reasoning parts from assistant messages and leaves everything else', () => {
    const msgs = [
      { role: 'user', content: 'do it' },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'hmm' }, { type: 'tool-call', toolCallId: '1', toolName: 'ping', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: '1', toolName: 'ping', output: { type: 'text', value: 'pong' } }] },
    ];
    const out = stripReasoning(msgs);
    expect(out[1].content).toEqual([{ type: 'tool-call', toolCallId: '1', toolName: 'ping', input: {} }]);
    expect(out[0]).toEqual(msgs[0]);
    expect(out[2]).toEqual(msgs[2]);
    expect(JSON.stringify(out)).not.toContain('reasoning');
  });
  it('REVIEW FOCUS 2: drops an assistant message that held only reasoning instead of sending it empty', () => {
    const out = stripReasoning([{ role: 'user', content: 'x' }, { role: 'assistant', content: [{ type: 'reasoning', text: 'only thoughts' }] }]);
    expect(out).toHaveLength(1);
    expect(out[0].role).toBe('user');
  });
  it('keeps string-content assistant messages untouched', () => {
    const m = { role: 'assistant', content: 'plain' };
    expect(stripReasoning([m])).toEqual([m]);
  });
});

import { estimateTokens, pruneMessages } from '../src/llm/messages';

const call = (id: string, big = 0) => ({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName: 'read_file', input: { path: 'a.js', content: 'x'.repeat(big) } }] });
const res = (id: string, text: string) => ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName: 'read_file', output: { type: 'text', value: text } }] });

describe('estimateTokens', () => {
  it('is characters over four, rounded up', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcde')).toBe(2);
  });
});

describe('pruneMessages', () => {
  const big = 'LINE\n'.repeat(2000);
  const msgs = [{ role: 'user', content: 'the task' }, call('1', 3000), res('1', big), call('2'), res('2', big), call('3'), res('3', big), call('4'), res('4', big)];
  it('keeps the task and the last N tool exchanges in full and summarises older results', () => {
    const out = pruneMessages(msgs, 2);
    expect(out).toHaveLength(msgs.length);
    expect(out[0]).toEqual(msgs[0]);
    expect(out[7]).toEqual(msgs[7]);
    expect(out[8]).toEqual(msgs[8]);
    expect(out[6]).toEqual(msgs[6]);
    const old = out[2].content[0].output.value as string;
    expect(old.startsWith('[earlier result trimmed]')).toBe(true);
    expect(old.length).toBeLessThan(200);
    expect(out[1].content[0].input.content.length).toBeLessThan(400);
  });
  it('keeps tool call and result ids paired', () => {
    const out = pruneMessages(msgs, 1);
    expect(out[1].content[0].toolCallId).toBe(out[2].content[0].toolCallId);
  });
  it('does nothing when there are not more exchanges than the window', () => {
    expect(pruneMessages(msgs, 10)).toEqual(msgs);
  });
});
