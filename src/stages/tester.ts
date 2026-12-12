import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { z } from 'zod';
import { handoffOf } from '../observability/spanOf';
import { PlanSchema, SpecSchema, type Conventions, type Spec, type Task } from '../schemas';
import type { StageContext } from './context';

export const HiddenFileSchema = z.object({ path: z.string(), content: z.string() });
export const HiddenTestsSchema = z.object({ taskId: z.string(), files: z.array(HiddenFileSchema) });
export type HiddenFile = z.infer<typeof HiddenFileSchema>;

const MAX_FILES = 3;
const SYSTEM = `You are an independent QA engineer. You write automated tests from a ticket, never from an implementation: you have not seen the code and you must not guess how it works inside.
Rules:
- Test only observable behaviour the ticket promises: inputs, outputs, errors, side effects named in the task or its acceptance criteria.
- Use only file paths and exported names given in the task. If a name is not given, test through the entry point the task describes.
- Use the project's own test framework and style as stated. Do not install anything. No network, no sleeping, no randomness.
- Include at least one edge or error case when the task implies one.
- Name each test after the behaviour it checks.`;

/** A test file name that matches the usual runner globs but can never collide with the builder's own test. */
export function hiddenName(path: string): string | undefined {
  const p = posix.normalize(path.replace(/\\/g, '/'));
  if (p.startsWith('/') || p.startsWith('../') || p.includes('/../') || /^[a-zA-Z]:/.test(p)) return undefined;
  if (!/\.(test|spec)\.[a-z]+$/i.test(p)) return undefined;
  return p.replace(/\.(test|spec)\./i, '.hidden.$1.');
}

/** Tests for the ids a task builds on: a retry or re-fix reuses the original task's tests; review fixes have none of their own. */
export const baseTaskId = (id: string) => id.replace(/-fix\d+$/, '');
const needsOwnTests = (id: string) => !/-fix\d+$/.test(id) && !/^rf\d/.test(id);

const dirOf = (ctx: StageContext) => join(ctx.artifacts.dir(ctx.runId), 'hidden-tests');
const read = (file: string): HiddenFile[] => { try { return HiddenTestsSchema.parse(JSON.parse(readFileSync(file, 'utf8'))).files; } catch { return []; } };

export function loadHiddenFiles(ctx: StageContext, taskIds: string[]): HiddenFile[] {
  return taskIds.flatMap((id) => read(join(dirOf(ctx), `${id}.json`)));
}

/** Every task that is done, plus any extra ids (the one being merged right now). */
export function doneTaskIds(ctx: StageContext, extra: string[] = []): string[] {
  const plan = ctx.artifacts.readOptional(ctx.runId, 'plan.json', PlanSchema);
  const done = (plan?.tasks ?? []).filter((t) => t.status === 'done').map((t) => baseTaskId(t.id));
  return [...new Set([...done, ...extra.map(baseTaskId)])].filter((id) => existsSync(join(dirOf(ctx), `${id}.json`)));
}

/** The tester agent: writes tests for one task from the ticket alone (no repo map, no code, no builder output). Stored outside the repo, so the builder cannot read or edit them. Never blocks a run. */
export async function ensureHiddenTests(ctx: StageContext, task: Task, conventions: Conventions): Promise<HiddenFile[]> {
  if (!ctx.config.get().limits.hiddenTests) return [];
  const id = baseTaskId(task.id);
  const file = join(dirOf(ctx), `${id}.json`);
  if (existsSync(file)) return read(file);
  if (!needsOwnTests(task.id)) return [];
  try {
    const spec: Spec | undefined = ctx.artifacts.readOptional(ctx.runId, 'spec.json', SpecSchema);
    const testDir = task.test ? dirname(task.test.replace(/\\/g, '/')) : 'test';
    const prompt = [
      `Ticket goal: ${spec?.goal ?? ctx.requirement}`,
      spec?.acceptanceCriteria.length ? `Acceptance criteria:\n${spec.acceptanceCriteria.map((a) => `- ${a}`).join('\n')}` : '',
      `TASK ${task.id}: ${task.title}\n${task.description}\nAcceptance: ${task.acceptance}\nFiles the implementation will live in: ${task.files.join(', ') || '(not specified)'}`,
      `Test framework and commands: stack=${conventions.stack.join(', ') || 'unknown'}; test command=${conventions.commands.test ?? 'none'}`,
      `Write up to ${MAX_FILES} test files. Put them in \`${testDir === '.' ? 'the project test directory' : testDir}\` and name them *.test.<ext> (or *.spec.<ext>).`,
    ].filter(Boolean).join('\n\n');
    const r = await ctx.llm.object('tester', { label: `tester.${task.id}`, system: SYSTEM, prompt, schema: z.object({ files: z.array(HiddenFileSchema).max(MAX_FILES) }) });
    const files: HiddenFile[] = [];
    for (const f of r.data.files) { const p = hiddenName(f.path); if (p && f.content.trim()) files.push({ path: p, content: f.content }); }
    if (!files.length) { ctx.bus.emit(ctx.runId, 'tester.skipped', { taskId: task.id, reason: 'the tester returned no usable test files' }); return []; }
    ctx.artifacts.write(ctx.runId, `hidden-tests/${id}.json`, { taskId: id, files });
    ctx.bus.emit(ctx.runId, 'tester.wrote', { taskId: task.id, files: files.map((f) => f.path) });
    handoffOf(ctx, { from: 'tester', to: 'verify', kind: 'hidden-tests', summary: `${files.length} hidden test file(s) for ${task.id}, written from the ticket only`, taskId: task.id, content: files.map((f) => `// ${f.path}\n${f.content}`).join('\n\n') });
    return files;
  } catch (e) {
    ctx.bus.emit(ctx.runId, 'tester.skipped', { taskId: task.id, reason: String((e as Error).message).slice(0, 200) });
    return [];
  }
}

/** Put the hidden files in the working tree for the duration of `fn`, then take them out again so they are never committed. A file that already exists is left alone. */
export async function withHiddenTests<T>(workdir: string, files: HiddenFile[], fn: () => Promise<T>): Promise<T> {
  const written: string[] = [];
  for (const f of files) {
    const p = join(workdir, f.path);
    if (existsSync(p)) continue;
    mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, f.content); written.push(p);
  }
  try { return await fn(); } finally { for (const p of written) { try { rmSync(p, { force: true }); } catch { /* best effort */ } } }
}

/** Failure output the builder may read: test names and assertion messages stay, lines copied from the hidden test source go. */
export function redactHidden(output: string, files: HiddenFile[]): string {
  if (!files.length) return output;
  const src = new Set(files.flatMap((f) => f.content.split('\n').map((l) => l.trim()).filter((l) => l.length >= 12)));
  return output.split('\n').filter((line) => {
    const t = line.replace(/^[\s│|>\d:.]+/, '').trim();
    return !(t.length >= 12 && src.has(t));
  }).join('\n');
}

export const hiddenDirName = 'hidden-tests';
export const listHiddenTaskIds = (ctx: StageContext): string[] => (existsSync(dirOf(ctx)) ? readdirSync(dirOf(ctx)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : []);
