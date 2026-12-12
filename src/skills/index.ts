import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Design guidance for UI work: Sunset's own agent docs, impeccable's craft rules and ui-ux-pro-max's UX guidelines.
 * Read at run time from where they are installed (never copied into a repo). A missing piece is skipped, never an error.
 * Models other than Claude cannot load skills themselves, so the text is put in the prompt.
 */
export interface SkillSources {
  /** .../sunset-ui/agents: global.md, rules.md, components/*.md */
  sunsetDir?: string;
  /** impeccable's reference/craft-floor.md */
  craftFloor?: string;
  /** ui-ux-pro-max's data/ux-guidelines.csv */
  uxGuidelines?: string;
  /** What could not be found, for "not verified" notes. */
  missing: string[];
}

const newest = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort().reverse() : []);

function findSunsetDir(workdir: string): string | undefined {
  const roots = [workdir];
  const apps = join(workdir, 'apps');
  if (existsSync(apps)) roots.push(...readdirSync(apps).map((a) => join(apps, a)));
  for (const r of roots) {
    const nm = join(r, 'node_modules');
    if (!existsSync(nm)) continue;
    const pkgs: string[] = [];
    try {
      for (const e of readdirSync(nm)) {
        if (e === 'sunset-ui') pkgs.push(join(nm, e));
        else if (e.startsWith('@') && existsSync(join(nm, e, 'sunset-ui'))) pkgs.push(join(nm, e, 'sunset-ui'));
      }
    } catch { /* an unreadable node_modules is the same as none */ }
    for (const p of pkgs) if (existsSync(join(p, 'agents', 'rules.md'))) return join(p, 'agents');
  }
  return undefined;
}

/** Environment overrides: FACTORY_SKILL_SUNSET (the agents folder), FACTORY_SKILL_IMPECCABLE (craft-floor.md), FACTORY_SKILL_UXPRO (ux-guidelines.csv). */
export function findSkillSources(env: NodeJS.ProcessEnv = process.env, home: string = homedir(), workdir = ''): SkillSources {
  const cache = join(home, '.claude', 'plugins', 'cache');
  const sunsetDir = env.FACTORY_SKILL_SUNSET || (workdir ? findSunsetDir(workdir) : undefined);
  const craftFloor = env.FACTORY_SKILL_IMPECCABLE
    || newest(join(cache, 'impeccable', 'impeccable')).map((v) => join(cache, 'impeccable', 'impeccable', v, 'skills', 'impeccable', 'reference', 'craft-floor.md')).find(existsSync);
  const uxGuidelines = env.FACTORY_SKILL_UXPRO
    || newest(join(cache, 'ui-ux-pro-max-skill', 'ui-ux-pro-max')).map((v) => join(cache, 'ui-ux-pro-max-skill', 'ui-ux-pro-max', v, '.claude', 'skills', 'ui-ux-pro-max', 'data', 'ux-guidelines.csv')).find(existsSync);
  const exists = (p?: string) => (p && existsSync(p) ? p : undefined);
  const out: SkillSources = { sunsetDir: exists(sunsetDir), craftFloor: exists(craftFloor), uxGuidelines: exists(uxGuidelines), missing: [] };
  if (!out.sunsetDir) out.missing.push('Sunset agent docs');
  if (!out.craftFloor) out.missing.push('impeccable craft rules');
  if (!out.uxGuidelines) out.missing.push('ui-ux-pro-max guidelines');
  return out;
}

const UI_FILE = /\.(tsx|jsx|css|scss|html|vue|svelte)$/i;
const UI_WORDS = /\b(page|form|dialog|modal|table|button|layout|screen|sidebar|navbar|menu|card|dashboard|component|ui|view|dropdown|tabs?|toast|upload (button|widget|field))\b/i;
/** Only UI tasks pay for design context. A plain rule, no model call. */
export function isUiTask(task: { title: string; description: string; files: string[] }, conventions: { packs: string[] }): boolean {
  if (task.files.some((f) => UI_FILE.test(f))) return true;
  return conventions.packs.includes('standards') && UI_WORDS.test(`${task.title} ${task.description}`);
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const read = (p: string): string => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };

/** Sunset component names (the file names in agents/components). */
export function listComponents(s: SkillSources): string[] {
  const dir = s.sunsetDir && join(s.sunsetDir, 'components');
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();
}

/** Components a task needs: the planner's explicit list first, then any component named in the text. File names are kebab-case (alert-dialog), text may say "AlertDialog" or "alert dialog". */
export function pickComponents(s: SkillSources, text: string, explicit: string[] = []): string[] {
  const all = listComponents(s);
  const bySlug = new Map(all.map((n) => [slug(n), n]));
  const out: string[] = [];
  for (const e of explicit) { const n = bySlug.get(slug(e)); if (n && !out.includes(n)) out.push(n); }
  let flat = slug(text);
  let words = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  // Longer names first so "alert-dialog" is found before "alert" and "dialog".
  for (const n of [...all].sort((a, b) => b.length - a.length)) {
    if (out.includes(n)) continue;
    const spaced = ` ${n.replace(/-/g, ' ')} `;
    const camel = slug(n);
    if (words.includes(spaced) || (camel.length > 4 && flat.includes(camel))) {
      out.push(n);
      // Take the matched text out so "alert-dialog" does not also count as "dialog".
      words = words.split(spaced).join(' '); flat = flat.split(camel).join('');
    }
  }
  return out;
}

const csvRows = (text: string): string[][] => {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(Boolean)) rows.push(row); row = []; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
};

/** The ui-ux-pro-max guideline rows that best match the task text, as short do / don't lines. */
export function uxGuidelinesFor(s: SkillSources, text: string, max = 6): string {
  if (!s.uxGuidelines) return '';
  const [head, ...rows] = csvRows(read(s.uxGuidelines));
  if (!head) return '';
  const ix = (n: string) => head.indexOf(n);
  const [cat, issue, desc, doIx, dont, sev] = [ix('Category'), ix('Issue'), ix('Description'), ix('Do'), ix("Don't"), ix('Severity')];
  const terms = [...new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 3))];
  const score = (r: string[]) => {
    const hay = `${r[cat]} ${r[issue]} ${r[desc]}`.toLowerCase();
    return terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0) + (r[sev] === 'High' ? 0.5 : 0) + (r[cat] === 'Accessibility' ? 0.5 : 0);
  };
  const best = rows.filter((r) => r.length > dont).map((r) => ({ r, s: score(r) })).filter((x) => x.s >= 1).sort((a, b) => b.s - a.s).slice(0, max);
  return best.map(({ r }) => `- ${r[cat]} / ${r[issue]}: do: ${r[doIx]}; don't: ${r[dont]}`).join('\n');
}

export type DesignRole = 'planner' | 'builder' | 'reviewer';
export interface DesignQuery { role: DesignRole; text: string; components?: string[]; budgetChars: number; /** only the core rules (the task is over its token budget) */ coreOnly?: boolean }

/** The design context for one role, within budget. Empty when no source is installed. */
export function designContext(s: SkillSources, q: DesignQuery): string {
  const sunset = (f: string) => (s.sunsetDir ? read(join(s.sunsetDir, f)).trim() : '');
  const parts: string[] = [];
  const add = (title: string, body: string) => { if (body) parts.push(`## ${title}\n${body}`); };
  add('Sunset UI: how agents must use it', sunset('global.md'));
  add('Sunset UI rules', sunset('rules.md'));
  add('Design craft rules (impeccable)', s.craftFloor ? read(s.craftFloor).trim() : '');
  if (q.role === 'planner') {
    const names = listComponents(s);
    if (names.length) add('Sunset components available (name the ones each UI task uses in its "components" field)', names.join(', '));
    return fit(parts, q.budgetChars);
  }
  if (!q.coreOnly) {
    for (const name of pickComponents(s, q.text, q.components)) add(`Sunset component: ${name}`, sunset(join('components', `${name}.md`)));
    const ux = uxGuidelinesFor(s, q.text);
    if (ux) add('UX guidelines that apply (ui-ux-pro-max)', ux);
  }
  return fit(parts, q.budgetChars);
}

/** Whole sections only, in order, until the budget is used. The first section is cut if it alone is too long. */
function fit(parts: string[], budget: number): string {
  const out: string[] = []; let used = 0;
  for (const p of parts) {
    if (used + p.length + 2 > budget) { if (!out.length) out.push(p.slice(0, budget)); break; }
    out.push(p); used += p.length + 2;
  }
  return out.join('\n\n');
}

const DOC_CAP = 4000;
/** What the builder's read_skill_doc tool returns. Names only: it never takes a path. */
export function readSkillDoc(s: SkillSources, name: string, sent: Set<string>, cap = DOC_CAP): string {
  const names = listComponents(s);
  const q = name.trim();
  if (!q) return names.length ? `Available docs: ${names.join(', ')}, rules, global, ux:<topic>` : 'No design docs are installed.';
  let key = q.toLowerCase(), body = '';
  if (key === 'rules' || key === 'global') body = s.sunsetDir ? read(join(s.sunsetDir, `${key}.md`)) : '';
  else if (key.startsWith('ux:')) body = uxGuidelinesFor(s, key.slice(3), 8);
  else { const n = pickComponents(s, '', [q])[0]; if (n) { key = n; body = read(join(s.sunsetDir!, 'components', `${n}.md`)); } }
  if (!body) return `No doc named "${q}". Available: ${names.join(', ') || 'none installed'}.`;
  if (sent.has(key)) return `"${q}" was already given to you in this task. Use what you have.`;
  sent.add(key);
  return body.length > cap ? `${body.slice(0, cap)}\n[truncated at ${cap} characters]` : body;
}
