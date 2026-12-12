import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { buildRepoMap } from '../repomap/repomap';
import { ConventionsSchema, type Conventions } from '../schemas';
import { handoffOf } from '../observability/spanOf';
import { runCommand } from '../tools/sandbox';
import type { StageContext } from './context';

const readJson = (f: string): any => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return undefined; } };

export function detectConventions(root: string): Conventions {
  const notes: string[] = [];
  const pkg = readJson(join(root, 'package.json'));
  const exists = (f: string) => existsSync(join(root, f));
  const pm: Conventions['packageManager'] = exists('pnpm-lock.yaml') ? 'pnpm' : exists('yarn.lock') ? 'yarn' : pkg ? 'npm' : 'none';
  const run = (s: string) => (s === 'test' ? (pm === 'pnpm' ? 'pnpm test' : pm === 'yarn' ? 'yarn test' : 'npm test') : `${pm === 'none' ? 'npm' : pm} run ${s}`);
  const scripts: Record<string, string> = pkg?.scripts ?? {};
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) } as Record<string, string>;

  const commands: Conventions['commands'] = {};
  if (pkg) {
    if (scripts.test) commands.test = run('test');
    if (scripts.lint) commands.lint = run('lint');
    if (scripts.typecheck) commands.typecheck = run('typecheck');
    else if (exists('tsconfig.json') && deps.typescript) commands.typecheck = 'npx tsc --noEmit';
    if (scripts.build) commands.build = run('build');
    if (scripts.start) commands.start = run('start'); else if (scripts.dev) commands.start = run('dev');
    if (Object.keys(deps).length) commands.install = pm === 'pnpm' ? 'pnpm install --frozen-lockfile' : pm === 'yarn' ? 'yarn install --frozen-lockfile' : exists('package-lock.json') ? 'npm ci' : 'npm install';
  } else notes.push('No package.json found: no commands could be discovered, so nothing can be verified automatically.');
  if (pkg && !commands.test) notes.push('No test command found: changes cannot be verified by tests.');

  const stack = ['react', 'vue', 'express', 'typescript', 'vitest', 'jest', 'vite', 'next', 'sequelize'].filter((k) => k in deps).concat(Object.keys(deps).filter((k) => /(^|\/)sunset-ui$/.test(k)));
  const candidates = ['AGENTS.md', 'CLAUDE.md', 'README.md', 'CONTRIBUTING.md'];
  const standardsDocs = candidates.filter(exists);
  if (existsSync(join(root, 'apps'))) for (const a of readdirSync(join(root, 'apps'))) for (const f of ['AGENTS.md', 'CLAUDE.md']) if (exists(`apps/${a}/${f}`)) standardsDocs.push(`apps/${a}/${f}`);
  if (existsSync(join(root, 'docs/specs'))) standardsDocs.push(...readdirSync(join(root, 'docs/specs')).filter((f) => f.endsWith('.md')).slice(0, 5).map((f) => `docs/specs/${f}`));

  const appDeps = existsSync(join(root, 'apps')) ? readdirSync(join(root, 'apps')).map((a) => readJson(join(root, 'apps', a, 'package.json'))?.dependencies ?? {}) : [];
  const docText = standardsDocs.slice(0, 6).map((d) => { try { return readFileSync(join(root, d), 'utf8'); } catch { return ''; } }).join('\n');
  const hasSunset = (d: Record<string, unknown>) => Object.keys(d).some((k) => /(^|\/)sunset-ui$/.test(k));
  const packs = hasSunset(deps) || appDeps.some((d: any) => hasSunset(d)) || /sunset ui|potato/i.test(docText) ? ['standards'] : [];

  const testLayout = ['test', 'tests', '__tests__'].filter((d) => exists(d)).join(', ') || (scripts.test ? 'see test script' : 'none detected');
  return ConventionsSchema.parse({ stack, packageManager: pm, commands, standardsDocs, standardsSummary: '', testLayout, packs, notes });
}

export async function runDiscover(ctx: StageContext): Promise<{ conventions: Conventions; repomap: string }> {
  const { bus, runId } = ctx;
  bus.emit(runId, 'stage.started', { stage: 'discover' });
  const conventions = detectConventions(ctx.workdir);
  if (conventions.commands.install && !existsSync(join(ctx.workdir, 'node_modules'))) {
    bus.emit(runId, 'discover.installing', { command: conventions.commands.install });
    const r = await runCommand(ctx.workdir, conventions.commands.install, 600, 1500, ctx.env);
    bus.emit(runId, 'discover.install', { ok: r.ok });
    if (!r.ok) conventions.notes.push(`Dependency install failed (${conventions.commands.install}); verification may not be possible. Output: ${r.output.slice(0, 400)}`);
  }
  const docs = conventions.standardsDocs.slice(0, 3).map((d) => `## ${d}\n${readFileSync(join(ctx.workdir, d), 'utf8').slice(0, 5000)}`).join('\n\n');
  if (docs) {
    bus.emit(runId, 'discover.summarising', {});
    const r =await ctx.llm.object('fast', {
      label: 'discover.standards', system: 'You summarise project engineering standards for another AI agent. Be precise and short.',
      prompt: `Summarise the rules an engineer must follow in this repo (commands, conventions, forbidden things) in at most 180 words:\n\n${docs}`,
      schema: z.object({ summary: z.string() }),
    });
    conventions.standardsSummary = r.data.summary;
  }
  const repomap = buildRepoMap(ctx.workdir);
  ctx.artifacts.write(runId, 'conventions.json', conventions);
  ctx.artifacts.write(runId, 'repomap.json', { map: repomap });
  handoffOf(ctx, { from: 'discover', to: 'spec', kind: 'conventions', summary: `Detected ${conventions.stack.join(', ') || 'unknown stack'}; commands: ${Object.entries(conventions.commands).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none'}`, content: JSON.stringify({ conventions, repomap }, null, 2) });
  bus.emit(runId, 'stage.completed', { stage: 'discover', packs: conventions.packs, notes: conventions.notes });
  return { conventions, repomap };
}
