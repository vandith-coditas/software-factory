import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Knowledge } from '../src/knowledge/knowledge';

const packs = join(process.cwd(), 'src', 'packs');
const put = (root: string, rel: string, text: string) => { const p = join(root, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
const repo = () => mkdtempSync(join(tmpdir(), 'sd-'));

describe('Sunset rules from node_modules', () => {
  it('reads agents/llms.txt from any scope', () => {
    for (const scope of ['@acme', '@other-org']) {
      const r = repo(); put(r, `node_modules/${scope}/sunset-ui/agents/llms.txt`, '## Tooltip\nTooltip explains an icon button.');
      expect(new Knowledge(r, packs).slice('tooltip for an icon button', 600, ['standards'])).toContain('Tooltip explains an icon button');
    }
  });
  it('reads an unscoped package and prefers llms-full.txt', () => {
    const r = repo(); put(r, 'node_modules/sunset-ui/agents/llms.txt', '## Short\nshort doc'); put(r, 'node_modules/sunset-ui/agents/llms-full.txt', '## Tooltip\nfull tooltip doc');
    expect(new Knowledge(r, packs).slice('tooltip', 600, ['standards'])).toContain('full tooltip doc');
  });
  it('finds the docs of an app inside apps/', () => {
    const r = repo(); put(r, 'apps/web/node_modules/@acme/sunset-ui/agents/llms.txt', '## Calendar\nCalendar picks a date.');
    expect(new Knowledge(r, packs).slice('calendar date picker', 600, ['standards'])).toContain('Calendar picks a date');
  });
  it('falls back to the bundled rules when the package is not installed', () => {
    const r = repo();
    const out = new Knowledge(r, packs).slice('dialog or sheet for a long form', 800, ['standards']).toLowerCase();
    expect(out).toContain('sheet'); expect(out).not.toContain('calendar picks');
    expect(new Knowledge(r, packs).packRules(['standards'])).toContain('Sunset UI');
  });
  it('returns nothing for a repo without the standards pack and without docs', () => {
    expect(new Knowledge(repo(), packs).slice('dialog', 500, [])).toBe('');
  });
});
