import { join } from 'node:path';
import { z } from 'zod';
import type { Conventions } from '../schemas';
import type { ToolDef } from '../llm/types';
import { withApp } from '../tools/app';
import { BrowserStepSchema, playwrightDriver, type BrowserDriver, type BrowserResult } from '../tools/browser';
import { scrub } from '../util/scrub';
import type { StageContext } from './context';

export interface BrowserCheckResult { ok: boolean; verified: boolean; detail: string; screenshot?: string }

const summarize = (r: BrowserResult): string => {
  const bits = [r.title ? `title "${r.title}"` : '', ...r.failures, ...r.pageErrors.map((e) => `page error: ${e}`)].filter(Boolean);
  return scrub(bits.join('; ') || 'page loaded');
};

/**
 * Open the running app in a real browser, screenshot it and fail on uncaught page errors or an error response.
 * "Could not run" (no Playwright, no Chromium, app not started) is reported as unverified, never as a failure.
 */
export async function runBrowserCheck(ctx: StageContext, conventions: Conventions, deps: { driver?: BrowserDriver } = {}): Promise<BrowserCheckResult> {
  const cfg = ctx.config.get();
  const finish = (r: BrowserCheckResult, extra: object = {}) => { ctx.artifacts.write(ctx.runId, 'browser.json', { ...r, ...extra }); ctx.bus.emit(ctx.runId, 'browser.checked', { ok: r.ok, verified: r.verified, detail: r.detail }); return r; };
  if (!cfg.browser.enabled) return finish({ ok: true, verified: false, detail: 'Browser check is off (browser.enabled is false)' });
  const start = conventions.commands.start;
  if (!start) return finish({ ok: true, verified: false, detail: 'No start command: browser check not run' });
  const shot = join(ctx.artifacts.dir(ctx.runId), 'browser', 'home.png');
  const driver = deps.driver ?? playwrightDriver;
  const app = await withApp({ cwd: ctx.workdir, command: start, env: ctx.env, smokePath: cfg.deploy.smokePath, startTimeoutSec: cfg.deploy.startTimeoutSec },
    (base) => driver.run({ workdir: ctx.workdir, url: `${base}${cfg.deploy.smokePath}`, steps: [], screenshotPath: shot, timeoutMs: cfg.browser.timeoutSec * 1000 }));
  if (!app.started || !app.value) return finish({ ok: true, verified: false, detail: `App did not start, so no browser check: ${app.detail}` });
  const r = app.value;
  if (!r.available) return finish({ ok: true, verified: false, detail: r.note ?? 'Browser not available' });
  return finish({ ok: r.ok, verified: true, detail: summarize(r), screenshot: r.screenshot }, { consoleErrors: r.consoleErrors.slice(0, 10) });
}

/** An agent tool: start the app, drive it like a person (click, fill, read text), report what happened. Only offered when the repo has a start command. */
export function browserTool(ctx: StageContext, conventions: Conventions, deps: { driver?: BrowserDriver } = {}): ToolDef | undefined {
  const cfg = ctx.config.get();
  const start = conventions.commands.start;
  if (!cfg.browser.enabled || !start) return undefined;
  return {
    name: 'browser_check',
    description: 'Start the app and open it in a real browser. Optional steps: click, fill, press, expectText, goto. Returns what the page showed and any errors, and saves a screenshot. Use it to check a UI change like a person would.',
    schema: z.object({ path: z.string().default('/'), steps: z.array(BrowserStepSchema).max(12).default([]), screenshot: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).default('check') }),
    execute: async ({ path, steps, screenshot }: { path: string; steps: z.infer<typeof BrowserStepSchema>[]; screenshot: string }) => {
      const driver = deps.driver ?? playwrightDriver;
      const shot = join(ctx.artifacts.dir(ctx.runId), 'browser', `${screenshot}.png`);
      const app = await withApp({ cwd: ctx.workdir, command: start, env: ctx.env, smokePath: cfg.deploy.smokePath, startTimeoutSec: cfg.deploy.startTimeoutSec },
        (base) => driver.run({ workdir: ctx.workdir, url: new URL(path.startsWith('/') ? path : `/${path}`, base).href, steps, screenshotPath: shot, timeoutMs: cfg.browser.timeoutSec * 1000 }));
      if (!app.started || !app.value) return `error: the app did not start: ${app.detail}`;
      const r = app.value;
      if (!r.available) return `error: ${r.note ?? 'browser not available'}`;
      return scrub(`${r.ok ? 'ok' : 'FAILED'}: ${summarize(r)}${r.consoleErrors.length ? `\nconsole errors: ${r.consoleErrors.slice(0, 5).join(' | ')}` : ''}\nscreenshot saved as ${screenshot}.png in the run artifacts`);
    },
  };
}
