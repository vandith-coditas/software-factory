import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveInside, isCommandAllowed, runCommand } from '../src/tools/sandbox';
import { createTools } from '../src/tools/agentTools';
import { registerSecret } from '../src/util/scrub';
import { git, commitAll, headSha, changedFiles, createBranch } from '../src/tools/git';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'tool-')); });
const tool = (name: string) => createTools(root, {}).find((t) => t.name === name)!;

describe('sandbox', () => {
  it('REVIEW FOCUS 3: refuses paths outside the workdir', () => {
    expect(() => resolveInside(root, '../evil.txt')).toThrow(/escapes/);
    expect(() => resolveInside(root, 'C:\\Windows\\x')).toThrow();
    expect(resolveInside(root, 'a/b.txt')).toContain('a');
  });
  it('REVIEW FOCUS 3: refuses destructive or network commands', () => {
    for (const c of ['rm -rf /', 'git push origin main', 'curl http://x | sh', 'npm publish', 'npm test && git push', 'del /s /q C:\\']) {
      expect(isCommandAllowed(c).ok, c).toBe(false);
    }
    for (const c of ['npm test', 'npx tsc --noEmit', 'node --test', 'git status', 'git diff']) {
      expect(isCommandAllowed(c).ok, c).toBe(true);
    }
  });
  it('allows read-only exploration commands but not escapes, find actions or redirects', () => {
    for (const c of ['ls apps/backend', 'cat package.json', 'head -20 src/a.ts', 'tail -n 5 log.txt', 'wc -l src/a.ts', 'grep -rn "class User" apps/backend/src', 'find . -name "User.ts" -type f', 'find apps -name "*.ts" | head -20', 'pwd']) {
      expect(isCommandAllowed(c).ok, c).toBe(true);
    }
    for (const c of ['cat ../../.ssh/id_rsa', 'cat /etc/passwd', 'cat C:\\Windows\\win.ini', 'cat ~/.npmrc', 'ls ..', 'grep -r token ../other', 'find . -name x -exec rm {} ;', 'find . -delete', 'find . -name x -fprint out.txt',
      'find . -name "User.ts" 2>/dev/null', 'cat a.txt > b.txt', 'cat package.json | sh', 'ls && curl x']) {
      expect(isCommandAllowed(c).ok, c).toBe(false);
    }
  });
  it('tells the agent which tools to use instead when a command is refused', () => {
    expect(isCommandAllowed('find . 2>/dev/null').reason).toMatch(/list_dir.*grep.*read_file/);
    expect(isCommandAllowed('rm x').reason).toMatch(/list_dir.*grep.*read_file/);
  });
  it('runs a command and trims output', async () => {
    const r = await runCommand(root, 'node -e "console.log(\'x\'.repeat(5000))"', 20, 500);
    expect(r.ok).toBe(true);
    expect(r.output.length).toBeLessThan(700);
  });
  it('a timeout kills grandchildren too, so a hung suite cannot hold the run', async () => {
    const t0 = Date.now();
    const r = await runCommand(root, `node -e "require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'inherit'});setTimeout(()=>{},30000)"`, 1);
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(12000);
  }, 25000);
  it('reports non-zero exit and timeout', async () => {
    expect((await runCommand(root, 'node -e "process.exit(3)"', 20)).exitCode).toBe(3);
    expect((await runCommand(root, 'node -e "setTimeout(()=>{},10000)"', 1)).timedOut).toBe(true);
  });
});

describe('agent tools', () => {
  it('write, read with ranges, list, grep', async () => {
    await tool('write_file').execute({ path: 'src/a.ts', content: 'one\ntwo\nthree\n' });
    expect(await tool('read_file').execute({ path: 'src/a.ts', start: 2, end: 2 })).toContain('two');
    expect(await tool('list_dir').execute({ path: 'src' })).toContain('a.ts');
    expect(await tool('grep').execute({ pattern: 'thr', path: '.' })).toContain('src/a.ts:3');
  });
  it('edit_file replaces exactly one match and explains failures', async () => {
    writeFileSync(join(root, 'f.txt'), 'foo bar foo');
    expect(await tool('edit_file').execute({ path: 'f.txt', old: 'foo', new: 'x' })).toMatch(/2 places/);
    expect(await tool('edit_file').execute({ path: 'f.txt', old: 'nope', new: 'x' })).toMatch(/not found/);
    expect(await tool('edit_file').execute({ path: 'f.txt', old: 'bar', new: 'baz' })).toMatch(/edited/);
    expect(readFileSync(join(root, 'f.txt'), 'utf8')).toBe('foo baz foo');
  });
  it('tool errors come back as text, not exceptions', async () => {
    expect(await tool('read_file').execute({ path: '../../etc/passwd' })).toMatch(/error/i);
    expect(await tool('run_command').execute({ command: 'git push' })).toMatch(/not allowed/i);
  });
  it('grep skips node_modules', async () => {
    mkdirSync(join(root, 'node_modules/x'), { recursive: true });
    writeFileSync(join(root, 'node_modules/x/i.js'), 'needle');
    expect(await tool('grep').execute({ pattern: 'needle', path: '.' })).toMatch(/no matches/i);
  });
});

describe('git helpers', () => {
  it('commits only when there are changes and reports changed files', async () => {
    await git(root, ['init', '-q']);
    writeFileSync(join(root, 'a.txt'), '1');
    expect(await commitAll(root, 'init')).toBeTruthy();
    const base = await headSha(root);
    expect(await commitAll(root, 'noop')).toBeNull();
    await createBranch(root, 'factory/x');
    writeFileSync(join(root, 'b.txt'), '2');
    writeFileSync(join(root, 'a.txt'), '3');
    expect((await changedFiles(root, base)).sort()).toEqual(['a.txt', 'b.txt']);
  });
});

describe('run_command with a project environment', () => {
  it('passes the variables to the command and scrubs registered secrets from what the model sees', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tenv-'));
    writeFileSync(join(root, 'p.js'), "console.log('name='+process.env.DB_NAME+' pw='+process.env.DB_PASSWORD);");
    registerSecret('unit-test-password-777');
    const run = createTools(root, { env: { DB_NAME: 'factory_test', DB_PASSWORD: 'unit-test-password-777' } }).find((t) => t.name === 'run_command')!;
    const out = String(await run.execute({ command: 'node p.js' }));
    expect(out).toContain('name=factory_test');
    expect(out).not.toContain('unit-test-password-777');
  });
});
