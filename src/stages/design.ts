import { homedir } from 'node:os';
import { findSkillSources, type SkillSources } from '../skills';
import type { StageContext } from './context';

const found = new Map<string, SkillSources>();

/** Where the design docs are for this run. Cached once Sunset is found (the first look may come before dependencies are installed). */
export function skillsOf(ctx: Pick<StageContext, 'workdir' | 'skills'>): SkillSources {
  if (ctx.skills) return ctx.skills;
  const hit = found.get(ctx.workdir);
  if (hit) return hit;
  const s = findSkillSources(process.env, homedir(), ctx.workdir);
  if (s.sunsetDir) found.set(ctx.workdir, s);
  return s;
}

export const designBudgetChars = (ctx: Pick<StageContext, 'config'>): number => ctx.config.get().limits.designContextTokens * 4;
