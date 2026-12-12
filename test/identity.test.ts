import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { commitAll, git } from '../src/tools/git';
import { gitSafe } from '../src/tools/publish';
import { setGitIdentity, getGitIdentity } from '../src/tools/identity';
import { ConfigService } from '../src/config/service';

afterEach(() => setGitIdentity({ name: 'software-factory', email: 'factory@users.noreply.github.com' }));

const repo = async () => { const d = mkdtempSync(join(tmpdir(), 'id-')); await execa('git', ['init', '-q', d]); return d; };

describe('git identity', () => {
  it('defaults to a neutral factory identity, not factory@local', async () => {
    expect(getGitIdentity().email).not.toBe('factory@local');
    const d = await repo(); writeFileSync(join(d, 'a.txt'), '1'); await commitAll(d, 'x');
    expect(await git(d, ['log', '-1', '--format=%an <%ae>'])).toBe('software-factory <factory@users.noreply.github.com>');
  });
  it('uses the configured name and email for commits and for gitSafe', async () => {
    setGitIdentity({ name: 'Acme Robot', email: 'robot@example.org' });
    const d = await repo(); writeFileSync(join(d, 'a.txt'), '1'); await commitAll(d, 'x');
    expect(await git(d, ['log', '-1', '--format=%an <%ae>'])).toBe('Acme Robot <robot@example.org>');
    writeFileSync(join(d, 'b.txt'), '2'); await git(d, ['add', '-A']);
    expect((await gitSafe(d, ['commit', '-q', '-m', 'y'])).ok).toBe(true);
    expect(await git(d, ['log', '-1', '--format=%an <%ae>'])).toBe('Acme Robot <robot@example.org>');
  });
  it('config has a git section with those defaults', () => {
    const c = new ConfigService({ dir: mkdtempSync(join(tmpdir(), 'idc-')), env: {} });
    expect(c.get().git).toEqual({ name: 'software-factory', email: 'factory@users.noreply.github.com' });
  });
});
