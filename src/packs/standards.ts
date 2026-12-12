import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { runCommand } from '../tools/sandbox';
import type { Gate } from './index';
import { readChanged, result } from './index';

const BANNED = ['@mui/', '@material-ui/', 'antd', '@ant-design/', '@chakra-ui/', 'react-bootstrap', 'bootstrap', '@mantine/', 'semantic-ui-react', 'primereact'];
const UI_FILE = (f: string) => /\.(tsx|jsx|ts|js)$/.test(f);

export const sunsetOnlyGate: Gate = {
  name: 'sunset-only', blocking: true,
  async run(ctx) {
    const hits: string[] = [];
    for (const { file, text } of readChanged(ctx, UI_FILE)) {
      for (const m of text.matchAll(/(?:from\s+|import\s+|require\()\s*['"]([^'"]+)['"]/g)) {
        const spec = m[1];
        if (BANNED.some((b) => spec === b.replace(/\/$/, '') || spec.startsWith(b))) hits.push(`${file} imports ${spec}`);
      }
    }
    return result(this, hits.length === 0, hits.length ? `Only Sunset UI is allowed. ${hits.join('; ')}` : 'No non-Sunset UI libraries imported');
  },
};

const LOGIN_ROUTE = /\.(post|get|put)\(\s*['"`]\/(auth\/)?(login|signin|sign-in)['"`]/;
export const potatoAuthGate: Gate = {
  name: 'potato-auth', blocking: true,
  async run(ctx) {
    const hits = readChanged(ctx, UI_FILE).filter(({ text }) => LOGIN_ROUTE.test(text) && !/potato/i.test(text)).map((h) => h.file);
    return result(this, hits.length === 0, hits.length ? `Login must go through Potato (/auth/potato). Hand-rolled login route in: ${hits.join(', ')}` : 'No hand-rolled login routes');
  },
};

export const repoChecksGate: Gate = {
  name: 'repo-checks', blocking: true,
  async run(ctx) {
    const roots = [ctx.workdir];
    const apps = join(ctx.workdir, 'apps');
    if (existsSync(apps)) roots.push(...readdirSync(apps).map((a) => join(apps, a)));
    const script = roots.map((r) => join(r, 'sunset-gaps', 'check.mjs')).find(existsSync);
    if (!script) return result(this, true, 'No repo-specific check script found (not verified)', false);
    const r = await runCommand(ctx.workdir, `node "${script}"`, ctx.timeoutSec, 1500);
    return result(this, r.ok, r.ok ? 'Repo check script passed' : `Repo check script failed:\n${r.output}`);
  },
};

/** The design detector is a local tool (the impeccable launcher). FACTORY_IMPECCABLE overrides where it is; otherwise the newest installed copy is used. */
export function findDetector(env: NodeJS.ProcessEnv, home: string): string | undefined {
  if (env.FACTORY_IMPECCABLE) return env.FACTORY_IMPECCABLE;
  const base = join(home, '.claude', 'plugins', 'cache', 'impeccable', 'impeccable');
  if (!existsSync(base)) return undefined;
  const launcher = process.platform === 'win32' ? 'impeccable.cmd' : 'impeccable';
  const found = readdirSync(base).sort().reverse().map((v) => join(base, v, 'skills', 'impeccable', 'scripts', launcher)).find(existsSync);
  return found ? `"${found}"` : undefined;
}

const DESIGN_FILE = (f: string) => /\.(tsx|jsx|css|scss|html|vue|svelte)$/.test(f);
interface Finding { name?: string; antipattern?: string; file?: string; line?: number }
/** Advisory: design quality is judged by a tool, so a finding warns the reviewer instead of blocking the run. */
export const designDetectorGate: Gate = {
  name: 'design-detector', blocking: false,
  async run(ctx) {
    const files = ctx.changed.filter(DESIGN_FILE).filter((f) => existsSync(join(ctx.workdir, f)));
    if (files.length === 0) return result(this, true, 'No UI files changed');
    const detector = findDetector(process.env, homedir());
    if (!detector) return result(this, true, 'Design detector is not installed (not verified)', false);
    const r = await runCommand(ctx.workdir, `${detector} detect --json ${files.map((f) => `"${f}"`).join(' ')}`, ctx.timeoutSec, 1500);
    const a = r.full.indexOf('['), b = r.full.lastIndexOf(']');
    let findings: Finding[];
    try { findings = JSON.parse(r.full.slice(a, b + 1)); } catch { return result(this, true, `Design detector gave no readable result (not verified): ${r.output.slice(0, 300)}`, false); }
    if (findings.length === 0) return result(this, true, 'No design problems found in changed UI files');
    const line = (f: Finding) => `${f.file ? relative(ctx.workdir, f.file).replace(/\\/g, '/') : '?'}:${f.line ?? 0} ${f.name ?? f.antipattern}`;
    const shown = findings.slice(0, 8).map(line).join('; ');
    return result(this, false, `${findings.length} design problem${findings.length === 1 ? '' : 's'}: ${shown}${findings.length > 8 ? `; and ${findings.length - 8} more` : ''}`);
  },
};

const FORBIDDEN_PROPS = /(?:^|\s)(className|style|asChild|render)(?=[\s=/]|$)/g;
/** Names imported from Sunset in this file, as local name to the component's real name. */
function sunsetImports(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](?:@[\w.-]+\/)?sunset-ui['"]/g)) {
    for (const part of m[1].split(',')) {
      const spec = part.trim().replace(/^type\s+/, '');
      if (!spec) continue;
      const [name, local] = spec.split(/\s+as\s+/);
      out.set((local ?? name).trim(), name.trim());
    }
  }
  return out;
}
/** The attributes written directly on a JSX tag (values in quotes or braces are blanked), with each character's offset in the file. */
function tagAttributes(text: string, from: number): { flat: string; at: number[] } {
  let flat = ''; const at: number[] = [];
  let depth = 0, quote = '';
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote && text[i - 1] !== '\\') quote = ''; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') { depth++; continue; }
    if (c === '}') { depth--; continue; }
    if (depth > 0) continue;
    if (c === '>') break;
    flat += c; at.push(i);
  }
  return { flat, at };
}
/** Sunset's own rule: never pass className, style, asChild or render to a Sunset component. Advisory so a model's slip does not fail a whole run. */
export const sunsetPropsGate: Gate = {
  name: 'sunset-props', blocking: false,
  async run(ctx) {
    const hits: string[] = [];
    for (const { file, text } of readChanged(ctx, (f) => /\.(tsx|jsx)$/.test(f))) {
      for (const [local, real] of sunsetImports(text)) {
        for (const m of text.matchAll(new RegExp(`<${local}(?=[\\s/>])`, 'g'))) {
          const { flat, at } = tagAttributes(text, m.index! + m[0].length);
          for (const p of flat.matchAll(FORBIDDEN_PROPS)) {
            const start = at[p.index! + p[0].length - p[1].length];
            hits.push(`${file}:${text.slice(0, start).split('\n').length} ${real} ${p[1]}`);
          }
        }
      }
    }
    const unique = [...new Set(hits)];
    return result(this, unique.length === 0, unique.length ? `${unique.length} forbidden prop${unique.length === 1 ? '' : 's'} on Sunset components (style the wrapper element instead): ${unique.slice(0, 8).join('; ')}${unique.length > 8 ? `; and ${unique.length - 8} more` : ''}` : 'No className, style, asChild or render on Sunset components');
  },
};

export const standardsGates: Gate[] = [sunsetOnlyGate, potatoAuthGate, repoChecksGate, designDetectorGate, sunsetPropsGate];
