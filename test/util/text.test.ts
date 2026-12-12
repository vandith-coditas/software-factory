import { describe, it, expect } from 'vitest';
import { trimOutput, estimateTokens, sha, stripAnsi } from '../../src/util/text';

describe('text utils', () => {
  it('leaves short text alone', () => expect(trimOutput('abc', 10)).toBe('abc'));
  it('trims long text keeping head and tail', () => {
    const t = 'H'.repeat(100) + 'M'.repeat(1000) + 'T'.repeat(100);
    const out = trimOutput(t, 200);
    expect(out.startsWith('H')).toBe(true);
    expect(out.endsWith('T')).toBe(true);
    expect(out).toContain('trimmed');
    expect(out.length).toBeLessThan(300);
  });
  it('estimates tokens', () => expect(estimateTokens('12345678')).toBe(2));
  it('hashes stably', () => expect(sha('a')).toBe(sha('a')));
  it('strips ansi', () => expect(stripAnsi('\u001b[31mred\u001b[0m')).toBe('red'));
});
