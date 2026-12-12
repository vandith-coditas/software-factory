import { contextBudgetChars } from '../llm/caps';
import type { Conventions, Task } from '../schemas';
import { emitPhase, summariseTool } from '../board/events';
import { handoffOf, spanOf } from '../observability/spanOf';
import { createTools } from '../tools/agentTools';
import { commitAll } from '../tools/git';
import type { StageContext } from './context';
import { browserTool } from './browserCheck';
import { z } from 'zod';
import { designContext, isUiTask, readSkillDoc } from '../skills';
import { designBudgetChars, skillsOf } from './design';

const SYSTEM = `You are an expert software engineer working inside a git repository (your current directory).
Rules:
- Read the relevant files before editing. Never guess APIs or props: check the code or the reference docs given.
- Make the smallest change that satisfies the task. Use edit_file with small unique snippets; use write_file only for new files.
- Add or update the test named in the task. Follow the project's existing style and standards.
- Do not start long-running servers. Run tests with run_command when useful.
- Never touch files outside the project. Never print or store secrets.
- When finished, reply with: DONE and a one-line summary.`;

export function packPrompt(ctx: StageContext, task: Task, conventions: Conventions, repomap: string, feedback?: string, cheap = false): string {
  const m = ctx.config.resolveRole('builder');
  const limits = ctx.config.get().limits;
  const budget = Math.min(contextBudgetChars(m), limits.buildContextTokens * 4);
  const docs = ctx.knowledge.slice(`${task.title} ${task.description}`, Math.floor(budget * 0.3), conventions.packs);
  const repoRules = ctx.knowledge.repoRules(Math.floor(budget * 0.1));
  const answer = ctx.store.escalationAnswer(ctx.runId, task.id);
  // Only UI tasks pay for design context. Over its token budget a task keeps just the core rules.
  const design = isUiTask(task, conventions) ? designContext(skillsOf(ctx), { role: 'builder', text: `${task.title} ${task.description} ${task.files.join(' ')}`, components: task.components, budgetChars: designBudgetChars(ctx), coreOnly: cheap }) : '';
  const parts = [
    `TASK ${task.id}: ${task.title}\n${task.description}\nAcceptance: ${task.acceptance}\nFiles likely touched: ${task.files.join(', ') || '(decide from the repo map)'}\nTest to add or update: ${task.test}`,
    `Commands: test=${conventions.commands.test ?? 'none'} lint=${conventions.commands.lint ?? 'none'} typecheck=${conventions.commands.typecheck ?? 'none'}`,
    conventions.standardsSummary && `Project standards:\n${conventions.standardsSummary.slice(0, Math.floor(budget * 0.15))}`,
    repoRules && `Repo rules (mandatory, from .factory/rules.md):\n${repoRules}`,
    docs && `Reference docs (use these, do not guess):\n${docs}`,
    design && `Design guidance (mandatory for UI work: Sunset components only, follow these rules; call read_skill_doc for any other component):\n${design}`,
    `Repo map:\n${repomap.slice(0, Math.floor(budget * 0.35))}`,
    answer && `Operator guidance for this task:\n${answer}`,
    feedback && `The previous attempt failed verification. Fix this:\n${feedback}`,
  ].filter(Boolean);
  return parts.join('\n\n');
}

/** Appended to a tool result so any backend sees it: tells the builder when its step budget is running low. */
export function budgetNote(used: number, max: number, wrote: boolean): string {
  const left = Math.max(0, max - used);
  if (!wrote && used >= Math.ceil(max * 0.7)) return `\n\n[Step budget: ${left} of ${max} steps left and you have not written any file yet. Stop exploring and use edit_file or write_file now.]`;
  if (wrote && left <= 2) return `\n\n[Step budget: ${left} steps left. Finish the change, then reply DONE with a one-line summary.]`;
  return '';
}

/** A builder that has read a lot and written nothing is looping. Past half its step budget in tool calls, reads are refused so the only useful move left is to write. */
export const readsBlocked = (used: number, max: number, wrote: boolean): boolean => !wrote && used >= Math.ceil(max * 0.5);
const READS_BLOCKED = 'Error: read limit reached. You have made many reads and written nothing. Reading is now disabled. Use write_file or edit_file to create or change the files the task names, working from what you already know. If something is unclear, make the simplest reasonable choice and write it.';

export async function buildTask(ctx: StageContext, task: Task, conventions: Conventions, repomap: string, feedback?: string, attempt = 1, cheap = false) {
  const limits = ctx.config.get().limits;
  const extraAllowed = Object.values(conventions.commands).filter((c): c is string => Boolean(c));
  const browser = browserTool(ctx, conventions);
  const skills = skillsOf(ctx), sentDocs = new Set<string>();
  const docTool = isUiTask(task, conventions) && skills.sunsetDir ? [{ name: 'read_skill_doc', description: 'Read one design doc: a Sunset component by name (e.g. "dialog"), "rules", "global", or "ux:<topic>". Call with an empty name to list what exists.', schema: z.object({ name: z.string().default('') }), execute: async (a: { name?: string }) => readSkillDoc(skills, String(a?.name ?? ''), sentDocs) }] : [];
  const raw = [...createTools(ctx.workdir, { extraAllowed, timeoutSec: limits.commandTimeoutSec, env: ctx.env }), ...(browser ? [browser] : []), ...docTool];
  let lastRead = 0, used = 0, wrote = false;
  const maxSteps = limits.builderMaxSteps;
  const tools = raw.map((t) => ({ ...t, execute: async (args: any) => {
    const read = t.name === 'read_file' || t.name === 'list_dir' || t.name === 'grep' || t.name === 'read_skill_doc';
    if (!read || Date.now() - lastRead > 3000) { // reads are chatty: at most one per 3s
      if (read) lastRead = Date.now();
      ctx.bus.emit(ctx.runId, 'agent.step', { taskId: task.id, agent: 'builder', summary: summariseTool(t.name, args) });
    }
    if (read && readsBlocked(used, maxSteps, wrote)) { used++; return READS_BLOCKED; }
    return spanOf(ctx, 'tool', t.name, { summary: summariseTool(t.name, args), path: typeof args?.path === 'string' ? args.path : undefined }, async (h) => {
      const argsBlob = h.blob(JSON.stringify(args));
      const diff = t.name === 'write_file' ? String(args?.content ?? '') : t.name === 'edit_file' ? `-${String(args?.old ?? '')}\n+${String(args?.new ?? '')}` : undefined;
      const diffBlob = diff === undefined ? undefined : h.blob(diff);
      const out = await t.execute(args);
      h.set({ ok: !/^error/i.test(out), argsBlob, diffBlob, resultBlob: h.blob(out) });
      used++;
      if ((t.name === 'write_file' || t.name === 'edit_file') && !/^error/i.test(out)) wrote = true;
      return out + budgetNote(used, maxSteps, wrote);
    });
  } }));
  const prompt = packPrompt(ctx, task, conventions, repomap, feedback, cheap);
  handoffOf(ctx, { from: 'planner', to: 'builder', kind: 'prompt', summary: `Prompt for ${task.id} (attempt ${attempt})`, taskId: task.id, content: prompt });
  const r = await ctx.llm.agent('builder', { label: `build.${task.id}`, system: SYSTEM, prompt, tools, maxSteps, cwd: ctx.workdir });
  const exhausted = r.steps >= maxSteps && !/^\s*DONE\b/i.test(r.text);
  emitPhase(ctx.bus, ctx.runId, task.id, 'committing', attempt, 'builder');
  const commit = await spanOf(ctx, 'commit', task.id, {}, async (h) => { const c = await commitAll(ctx.workdir, `feat(factory): ${task.title} [${task.id}]`); h.set({ sha: c ? String(c) : undefined }); return c; });
  ctx.bus.emit(ctx.runId, 'build.done', { taskId: task.id, commit, steps: r.steps, exhausted, summary: r.text.slice(0, 200) });
  return { commit, usage: r.usage, exhausted };
}
