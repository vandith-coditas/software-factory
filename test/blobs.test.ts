import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BlobStore } from '../src/observability/blobs';

function rig(over: { capture?: boolean; max?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'blobs-'));
  const store = new BlobStore({ dirOf: (r) => join(root, r), captureContent: () => over.capture ?? true, maxBytes: () => over.max ?? 2_000_000 });
  return { root, store };
}

describe('BlobStore', () => {
  it('is content addressed and round-trips', () => {
    const { store } = rig();
    const a = store.put('r1', 'hello')!;
    expect(store.put('r1', 'hello')).toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(store.get('r1', a)).toBe('hello');
  });
  it('scrubs secrets before hashing and writing', () => {
    const { store, root } = rig();
    const sha = store.put('r1', 'key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 end')!;
    expect(store.get('r1', sha)).not.toContain('sk-ant-api03');
    expect(readdirSync(join(root, 'r1', 'trace'))).toEqual([`${sha}.txt`]);
  });
  it('truncates oversize content with a marker', () => {
    const { store } = rig({ max: 1000 });
    const body = store.get('r1', store.put('r1', 'x'.repeat(5000))!)!;
    expect(body.length).toBeLessThan(1200);
    expect(body).toMatch(/\[truncated \d+ bytes\]$/);
  });
  it('writes nothing when captureContent is off', () => {
    const { store, root } = rig({ capture: false });
    expect(store.put('r1', 'secret plan')).toBeUndefined();
    expect(() => readdirSync(join(root, 'r1', 'trace'))).toThrow();
  });
  it('rejects path-like shas on read', () => {
    expect(rig().store.get('r1', '../../etc/passwd')).toBeUndefined();
  });
});
