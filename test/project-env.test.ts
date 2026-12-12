import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/store';
import { isSecretKey, parseEnvText } from '../src/work/envFile';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const fresh = () => new Store(join(mkdtempSync(join(tmpdir(), 'penv-')), 'f.db'));

describe('parseEnvText', () => {
  it('reads a typical .env: comments, export, quotes, inline comments, a url with a password', () => {
    const r = parseEnvText('# database\nexport DB_NAME=factory_test\nDB_USER="app user"\nDATABASE_URL=postgres://u:p@localhost:5432/db?ssl=false # local\n\nEMPTY=\n');
    expect(r).toEqual({ ok: true, env: { DB_NAME: 'factory_test', DB_USER: 'app user', DATABASE_URL: 'postgres://u:p@localhost:5432/db?ssl=false', EMPTY: '' } });
  });
  it('reads a quoted multi-line value', () => {
    const r = parseEnvText('KEY="line1\nline2"\nB=2');
    expect(r).toMatchObject({ ok: true, env: { KEY: 'line1\nline2', B: '2' } });
  });
  it('REVIEW FOCUS 3: rejects an empty paste and a paste with no variables', () => {
    expect(parseEnvText('')).toMatchObject({ ok: false });
    expect(parseEnvText('   \n# only a comment\n')).toMatchObject({ ok: false });
    expect(parseEnvText('this is not an env file')).toMatchObject({ ok: false });
  });
  it('rejects names that are not valid variable names', () => {
    expect(parseEnvText('1BAD=x')).toMatchObject({ ok: false });
    expect(parseEnvText('BAD-NAME=x')).toMatchObject({ ok: false });
  });
  it('REVIEW FOCUS 4: refuses names that would change how the factory runs its children', () => {
    for (const k of ['PATH', 'Path', 'NODE_OPTIONS', 'LD_PRELOAD', 'HOME', 'USERPROFILE', 'SystemRoot']) {
      const r = parseEnvText(`${k}=x`);
      expect(r.ok).toBe(false);
      expect(r.ok === false && r.error).toContain(k);
    }
  });
  it('enforces size limits', () => {
    expect(parseEnvText(Array.from({ length: 101 }, (_, i) => `K${i}=v`).join('\n'))).toMatchObject({ ok: false });
    expect(parseEnvText(`BIG=${'x'.repeat(10_001)}`)).toMatchObject({ ok: false });
  });
  it('does not put a value in the error message', () => {
    const r = parseEnvText('NODE_OPTIONS=supersecretvalue123');
    expect(r.ok === false && r.error).not.toContain('supersecretvalue123');
  });
});

describe('isSecretKey', () => {
  it('flags credentials and connection strings, not plain settings', () => {
    for (const k of ['DB_PASSWORD', 'JWT_SECRET', 'SENDGRID_API_KEY', 'API_TOKEN', 'DATABASE_URL', 'REDIS_URL', 'SENTRY_DSN']) expect(isSecretKey(k)).toBe(true);
    for (const k of ['PORT', 'DB_NAME', 'DB_USER', 'PHOTOS_PATH', 'NODE_ENV']) expect(isSecretKey(k)).toBe(false);
  });
});

describe('project environment in the store', () => {
  const mk = (s: Store) => s.ensureProject({ repo: '/r', name: 'r' }).project;
  it('stores values, lists only names on the row, and merges by default', () => {
    const s = fresh(); const p = mk(s);
    expect(p.envKeys).toEqual([]);
    expect(s.setProjectEnv(p.id, { A: '1', B: '2' }, 'merge')).toEqual(['A', 'B']);
    expect(s.setProjectEnv(p.id, { B: '3', C: '4' }, 'merge')).toEqual(['A', 'B', 'C']);
    expect(s.getProjectEnv(p.id)).toEqual({ A: '1', B: '3', C: '4' });
    expect(s.getProject(p.id)!.envKeys).toEqual(['A', 'B', 'C']);
    expect(JSON.stringify(s.getProject(p.id))).not.toContain('"3"');
  });
  it('replace swaps the whole environment', () => {
    const s = fresh(); const p = mk(s);
    s.setProjectEnv(p.id, { A: '1', B: '2' }, 'merge');
    expect(s.setProjectEnv(p.id, { Z: '9' }, 'replace')).toEqual(['Z']);
    expect(s.getProjectEnv(p.id)).toEqual({ Z: '9' });
  });
  it('an unknown project has an empty environment', () => { expect(fresh().getProjectEnv('nope')).toEqual({}); });
  it('REVIEW FOCUS 5: opens a database made before environments existed', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'penv-old-')), 'f.db');
    const old = new DatabaseSync(file);
    old.exec('CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT, repo TEXT, repo_key TEXT UNIQUE, paused INTEGER DEFAULT 0, created_at INTEGER);');
    old.prepare('INSERT INTO projects VALUES (?,?,?,?,?,?)').run('prj-1', 'p', '/r', '/r', 0, 1);
    old.close();
    const s = new Store(file);
    expect(s.getProject('prj-1')!.envKeys).toEqual([]);
    expect(s.setProjectEnv('prj-1', { A: '1' }, 'merge')).toEqual(['A']);
  });
});
