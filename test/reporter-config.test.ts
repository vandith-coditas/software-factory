import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService, publicConfig } from '../src/config/service';

describe('reporter token', () => {
  it('is stored, defaults to null, and is masked in the public config', () => {
    const c = new ConfigService({ dir: mkdtempSync(join(tmpdir(), 'rc-')), env: {} });
    expect(c.get().reporter.token).toBeNull();
    c.patch({ reporter: { url: 'http://f/x', token: 'team-secret-123' } });
    expect(c.get().reporter.token).toBe('team-secret-123');
    expect(JSON.stringify(publicConfig(c.get()))).not.toContain('team-secret-123');
    expect((publicConfig(c.get()) as any).reporter.token).toBe('***');
  });
});
