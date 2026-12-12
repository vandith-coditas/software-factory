import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const split = (text: string): string[] => text.split(/\n(?=#{1,3} )/).map((s) => s.trim()).filter(Boolean);
const terms = (q: string): string[] => [...new Set(q.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2))];

export class Knowledge {
  constructor(private workdir: string, private packsDir: string) {}

  /** The UI kit's own rules for agents, from whichever scope installed it: node_modules/<scope?>/sunset-ui/agents/llms*.txt (or the package root). Undefined when absent; the bundled rules are the fallback. */
  private sunsetDocs(): string | undefined {
    const roots = [this.workdir];
    const apps = join(this.workdir, 'apps');
    if (existsSync(apps)) roots.push(...readdirSync(apps).map((a) => join(apps, a)));
    for (const r of roots) {
      const nm = join(r, 'node_modules');
      if (!existsSync(nm)) continue;
      const pkgs: string[] = [];
      try {
        for (const e of readdirSync(nm)) {
          if (e === 'sunset-ui') pkgs.push(join(nm, e));
          else if (e.startsWith('@')) { const p = join(nm, e, 'sunset-ui'); if (existsSync(p)) pkgs.push(p); }
        }
      } catch { /* an unreadable node_modules is the same as none */ }
      for (const pkg of pkgs) for (const sub of ['agents', '']) for (const f of ['llms-full.txt', 'llms.txt']) {
        const p = join(pkg, sub, f);
        if (existsSync(p)) return readFileSync(p, 'utf8');
      }
    }
    return undefined;
  }

  /** Rules the target repo keeps for itself in .factory/rules.md (or the same file under each app folder). They apply on top of any pack. */
  repoRules(maxChars: number): string {
    const roots = [this.workdir];
    const apps = join(this.workdir, 'apps');
    if (existsSync(apps)) roots.push(...readdirSync(apps).map((a) => join(apps, a)));
    const texts = roots.map((r) => join(r, '.factory', 'rules.md')).filter(existsSync).map((p) => readFileSync(p, 'utf8').trim());
    return texts.join('\n\n').slice(0, maxChars);
  }

  /** The bundled rule files of the given packs, whole (the review checks a diff against all of them). */
  packRules(packs: string[]): string {
    if (!packs.includes('standards')) return '';
    return ['sunset-rules.md', 'design-rules.md', 'potato.md'].map((f) => join(this.packsDir, 'standards', f)).filter(existsSync).map((p) => readFileSync(p, 'utf8')).join('\n\n');
  }

  private sources(packs: string[]): string[] {
    const out: string[] = [];
    if (packs.includes('standards')) {
      for (const f of ['sunset-rules.md', 'design-rules.md', 'potato.md']) {
        const p = join(this.packsDir, 'standards', f);
        if (existsSync(p)) out.push(readFileSync(p, 'utf8'));
      }
      const s = this.sunsetDocs();
      if (s) out.push(s);
    }
    return out;
  }

  slice(query: string, maxChars: number, packs: string[]): string {
    const q = terms(query);
    const sections = this.sources(packs).flatMap(split).map((s) => ({ s, score: q.reduce((n, t) => n + (s.toLowerCase().includes(t) ? 1 : 0), 0) }));
    const picked: string[] = []; let used = 0;
    for (const { s, score } of sections.sort((a, b) => b.score - a.score)) {
      if (score === 0 && picked.length) break;
      const piece = s.length > maxChars ? s.slice(0, maxChars) : s;
      if (used + piece.length > maxChars) continue;
      picked.push(piece); used += piece.length + 2;
    }
    return picked.join('\n\n');
  }
}
