import { describe, it, expect } from 'vitest';
import { chunkDiff } from '../src/stages/diffChunks';

const file = (name: string, n: number) => `diff --git a/${name} b/${name}\n+${'x'.repeat(n)}\n`;

describe('chunkDiff', () => {
  it('keeps a small diff as one chunk, unchanged', () => {
    const d = file('a.ts', 100);
    expect(chunkDiff(d, 1000, 4)).toEqual({ chunks: [d], omitted: [] });
  });
  it('an empty diff is one empty chunk', () => { expect(chunkDiff('', 1000, 4)).toEqual({ chunks: [''], omitted: [] }); });
  it('groups whole files into chunks no bigger than the size', () => {
    const r = chunkDiff(file('a.ts', 400) + file('b.ts', 400) + file('c.ts', 400), 1000, 4);
    expect(r.chunks).toHaveLength(2);
    expect(r.chunks.every((c) => c.length <= 1000)).toBe(true);
    expect(r.chunks.join('')).toContain('c.ts');
    expect(r.omitted).toEqual([]);
  });
  it('REVIEW FOCUS 6: names the files it could not fit instead of dropping them silently', () => {
    const r = chunkDiff(file('a.ts', 900) + file('b.ts', 900) + file('c.ts', 900), 1000, 2);
    expect(r.chunks).toHaveLength(2);
    expect(r.omitted).toEqual(['c.ts']);
  });
  it('REVIEW FOCUS 6: one huge file is cut but does not hide the files after it', () => {
    const r = chunkDiff(file('big.ts', 5000) + file('small.ts', 100), 1000, 3);
    const all = r.chunks.join('');
    expect(all).toContain('small.ts');
    expect(all).toContain('rest of this file');
    expect(r.chunks.every((c) => c.length <= 1000)).toBe(true);
  });
});
