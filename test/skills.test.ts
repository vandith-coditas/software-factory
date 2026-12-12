import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { designContext, findSkillSources, isUiTask, listComponents, pickComponents, readSkillDoc, uxGuidelinesFor, type SkillSources } from '../src/skills';

let root: string, s: SkillSources, home: string, work: string;
const w = (p: string, t: string) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, t); };

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'skills-'));
  home = join(root, 'home'); work = join(root, 'work');
  const agents = join(work, 'node_modules', '@coditas-ai', 'sunset-ui', 'agents');
  w(join(agents, 'global.md'), 'GLOBAL RULES'); w(join(agents, 'rules.md'), 'SUNSET RULES');
  for (const c of ['dialog', 'alert-dialog', 'alert', 'table', 'sheet']) w(join(agents, 'components', `${c}.md`), `# ${c} doc\n` + 'x'.repeat(5000));
  w(join(home, '.claude/plugins/cache/impeccable/impeccable/4.9.2/skills/impeccable/reference/craft-floor.md'), 'CRAFT FLOOR');
  w(join(home, '.claude/plugins/cache/ui-ux-pro-max-skill/ui-ux-pro-max/2.15.0/.claude/skills/ui-ux-pro-max/data/ux-guidelines.csv'),
    `No,Category,Issue,Platform,Description,Do,Don't,Code Example Good,Code Example Bad,Severity\n1,Forms,Inline validation,Web,Validate form fields as the user types,"Show errors next to the field, with a reason",Wait until submit,ok,bad,High\n2,Animation,Reduced motion,Web,Respect motion preferences,Use prefers-reduced-motion,Always animate,ok,bad,Medium\n`);
  s = findSkillSources({}, home, work);
});

describe('findSkillSources', () => {
  it('finds Sunset, impeccable and ui-ux-pro-max where they are installed', () => {
    expect(s.sunsetDir).toContain('sunset-ui'); expect(s.craftFloor).toContain('craft-floor.md'); expect(s.uxGuidelines).toContain('ux-guidelines.csv'); expect(s.missing).toEqual([]);
  });
  it('reports what is missing and never throws', () => {
    const none = findSkillSources({}, join(root, 'nowhere'), join(root, 'nowhere'));
    expect(none.missing).toEqual(['Sunset agent docs', 'impeccable craft rules', 'ui-ux-pro-max guidelines']);
    expect(designContext(none, { role: 'builder', text: 'a dialog', budgetChars: 1000 })).toBe('');
  });
  it('environment variables override the search', () => {
    expect(findSkillSources({ FACTORY_SKILL_IMPECCABLE: join(home, '.claude/plugins/cache/impeccable/impeccable/4.9.2/skills/impeccable/reference/craft-floor.md') }, join(root, 'nowhere')).craftFloor).toBeTruthy();
  });
});

describe('isUiTask', () => {
  const t = (title: string, files: string[] = [], description = '') => ({ title, description, files });
  it('is true for UI files, and for UI words only when Sunset is in use', () => {
    expect(isUiTask(t('x', ['apps/frontend/src/Page.tsx']), { packs: [] })).toBe(true);
    expect(isUiTask(t('Add a confirm dialog', ['src/a.ts']), { packs: ['standards'] })).toBe(true);
    expect(isUiTask(t('Add a confirm dialog', ['src/a.ts']), { packs: [] })).toBe(false);
  });
  it('is false for backend work', () => { expect(isUiTask(t('Add profile_image_url field and migration', ['apps/backend/src/User.ts']), { packs: ['standards'] })).toBe(false); });
});

describe('components', () => {
  it('lists components and picks the ones named, longest name first', () => {
    expect(listComponents(s)).toEqual(['alert', 'alert-dialog', 'dialog', 'sheet', 'table']);
    expect(pickComponents(s, 'Use an AlertDialog to confirm, then show a Table')).toEqual(['alert-dialog', 'table']);
    expect(pickComponents(s, 'open a dialog')).toEqual(['dialog']);
  });
  it('puts the planner\'s explicit list first and ignores unknown names', () => {
    expect(pickComponents(s, 'a table of rows', ['Sheet', 'Nonsense'])).toEqual(['sheet', 'table']);
  });
});

describe('uxGuidelinesFor', () => {
  it('returns only the rows that match the task', () => {
    const g = uxGuidelinesFor(s, 'a signup form with field validation');
    expect(g).toContain('Inline validation'); expect(g).not.toContain('Reduced motion');
  });
});

describe('designContext', () => {
  it('builder: core rules first, then the task\'s components and matching UX guidelines', () => {
    const c = designContext(s, { role: 'builder', text: 'a form in a dialog', budgetChars: 30000 });
    expect(c.indexOf('GLOBAL RULES')).toBeLessThan(c.indexOf('SUNSET RULES')); expect(c).toContain('CRAFT FLOOR'); expect(c).toContain('# dialog doc'); expect(c).toContain('Inline validation');
    expect(c).not.toContain('# table doc');
  });
  it('stays inside the budget and drops whole component docs rather than cutting them', () => {
    const c = designContext(s, { role: 'builder', text: 'dialog table sheet', budgetChars: 12000 });
    expect(c.length).toBeLessThanOrEqual(12000); expect(c).toContain('SUNSET RULES');
    expect(c.match(/# \w+ doc\n/g)).toHaveLength(2); // whole docs only: the third did not fit, so it is left out
  });
  it('coreOnly leaves out components', () => { expect(designContext(s, { role: 'builder', text: 'dialog', budgetChars: 30000, coreOnly: true })).not.toContain('# dialog doc'); });
  it('planner gets the component names, not their docs', () => {
    const c = designContext(s, { role: 'planner', text: '', budgetChars: 30000 });
    expect(c).toContain('alert-dialog, dialog'); expect(c).not.toContain('# dialog doc');
  });
});

describe('readSkillDoc', () => {
  it('lists, reads by name, caps, and does not repeat', () => {
    const sent = new Set<string>();
    expect(readSkillDoc(s, '', sent)).toContain('alert-dialog');
    const d = readSkillDoc(s, 'AlertDialog', sent);
    expect(d).toContain('# alert-dialog doc'); expect(d).toContain('[truncated at 4000 characters]');
    expect(readSkillDoc(s, 'alert-dialog', sent)).toMatch(/already given/);
    expect(readSkillDoc(s, 'rules', sent)).toBe('SUNSET RULES');
  });
  it('takes names only, never a path', () => {
    expect(readSkillDoc(s, '../../package.json', new Set())).toMatch(/No doc named/);
    expect(readSkillDoc(s, 'C:\\Windows\\win.ini', new Set())).toMatch(/No doc named/);
  });
});
