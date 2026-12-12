import { execa } from 'execa';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { scrub } from '../util/scrub';

export const BrowserStepSchema = z.object({
  action: z.enum(['click', 'fill', 'press', 'expectText', 'goto']),
  selector: z.string().max(300).optional(), value: z.string().max(500).optional(),
});
export type BrowserStep = z.infer<typeof BrowserStepSchema>;

export interface BrowserRequest { workdir: string; url: string; steps: BrowserStep[]; screenshotPath: string; timeoutMs: number }
export interface BrowserResult {
  /** false when there is no Playwright or no Chromium: the check could not run, which is not the same as failing. */
  available: boolean; ok: boolean; title?: string; finalUrl?: string; screenshot?: string;
  pageErrors: string[]; consoleErrors: string[]; failures: string[]; note?: string;
}
export interface BrowserDriver { run(req: BrowserRequest): Promise<BrowserResult> }

/** The browser only ever visits the app the factory itself started, on this machine. */
export const isLocalUrl = (u: string): boolean => { try { const x = new URL(u); return (x.protocol === 'http:') && ['127.0.0.1', 'localhost'].includes(x.hostname); } catch { return false; } };

const SCRIPT = `
import { pathToFileURL } from 'node:url';
const input = JSON.parse(process.argv[2]);
const out = { available: true, ok: true, pageErrors: [], consoleErrors: [], failures: [] };
let browser;
try {
  const pw = await import(pathToFileURL(input.pw).href);
  const chromium = pw.chromium ?? pw.default?.chromium;
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') out.consoleErrors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => out.pageErrors.push(String(e && e.message).slice(0, 300)));
  const resp = await page.goto(input.url, { timeout: input.timeoutMs });
  if (resp && resp.status() >= 400) out.failures.push('GET ' + input.url + ' returned ' + resp.status());
  for (const s of input.steps) {
    try {
      if (s.action === 'goto') await page.goto(new URL(s.value || '/', input.url).href, { timeout: input.timeoutMs });
      else if (s.action === 'click') await page.locator(s.selector).first().click({ timeout: 8000 });
      else if (s.action === 'fill') await page.locator(s.selector).first().fill(s.value || '', { timeout: 8000 });
      else if (s.action === 'press') await page.locator(s.selector || 'body').first().press(s.value || 'Enter', { timeout: 8000 });
      else if (s.action === 'expectText') { const t = await page.locator('body').innerText(); if (!t.includes(s.value || '')) out.failures.push('expected text not found: ' + s.value); }
    } catch (e) { out.failures.push(s.action + ' ' + (s.selector || s.value || '') + ': ' + String(e && e.message).split('\\n')[0]); break; }
  }
  out.title = await page.title(); out.finalUrl = page.url();
  const body = (await page.locator('body').innerText()).trim();
  if (!body) out.failures.push('the page body is empty');
  await page.screenshot({ path: input.shot, fullPage: true }); out.screenshot = input.shot;
} catch (e) {
  const msg = String(e && e.message);
  if (/Executable doesn't exist|browserType\\.launch|install/i.test(msg)) { out.available = false; out.note = 'Chromium is not installed. Run: npx playwright install chromium'; }
  else out.failures.push(msg.split('\\n')[0]);
} finally { if (browser) await browser.close().catch(() => {}); }
out.ok = out.available && out.failures.length === 0 && out.pageErrors.length === 0;
console.log('\\n@@RESULT@@' + JSON.stringify(out));
`;

const unavailable = (note: string): BrowserResult => ({ available: false, ok: false, pageErrors: [], consoleErrors: [], failures: [], note });

/** Playwright from the project's own node_modules (or the factory's). A subprocess, so a browser crash never takes the factory down. */
export const playwrightDriver: BrowserDriver = {
  async run(req) {
    if (!isLocalUrl(req.url)) return unavailable(`Refusing to open ${req.url}: only the local app may be visited`);
    let pw: string | undefined;
    for (const name of ['playwright', '@playwright/test', 'playwright-core']) {
      try { pw = createRequire(join(req.workdir, 'package.json')).resolve(name, { paths: [req.workdir, process.cwd()] }); break; } catch { /* try the next name */ }
    }
    if (!pw) return unavailable('Playwright is not installed in the project. Install it (npm i -D @playwright/test) and run: npx playwright install chromium');
    const tmp = mkdtempSync(join(tmpdir(), 'pwrun-'));
    try {
      mkdirSync(dirname(req.screenshotPath), { recursive: true });
      const file = join(tmp, 'run.mjs'); writeFileSync(file, SCRIPT);
      const r = await execa('node', [file, JSON.stringify({ pw, url: req.url, steps: req.steps, shot: req.screenshotPath, timeoutMs: req.timeoutMs })], { cwd: req.workdir, reject: false, timeout: req.timeoutMs + 60_000, all: true });
      const line = String(r.all ?? '').split('\n').reverse().find((l) => l.startsWith('@@RESULT@@'));
      if (!line) return { available: true, ok: false, pageErrors: [], consoleErrors: [], failures: [`the browser run produced no result: ${scrub(String(r.all ?? '').slice(-300))}`] };
      const out = JSON.parse(line.slice('@@RESULT@@'.length)) as BrowserResult;
      return { ...out, failures: out.failures.map(scrub), pageErrors: out.pageErrors.map(scrub), consoleErrors: out.consoleErrors.map(scrub) };
    } catch (e) { return { available: true, ok: false, pageErrors: [], consoleErrors: [], failures: [scrub((e as Error).message).split('\n')[0]] }; }
    finally { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* temp only */ } }
  },
};
