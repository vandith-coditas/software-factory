import { buildTree, handoffsOf } from '../observability/tree';
import { buildTranscript } from '../observability/transcript';
﻿import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { boardFor, projectBoardFor, statusFor, taskDetailFor, workspaceFor } from '../board/service';
import { publicConfig } from '../config/service';
import { SHARED_QWEN, applySharedQwen } from '../config/presets';
import { ROLES, type Role } from '../config/types';
import { scrub, type FactoryEvent } from '../events/bus';
import type { Factory } from '../factory';
import { assertAllowed, forbiddenReason, revealProblems } from '../llm/guard';
import { probeModel } from '../llm/probe';
import { realGh, type Gh } from '../tools/gh';
import { forkRepo, type ForkDeps } from '../work/fork';
import { currentTicket, itemStatus } from '../work/status';
import { projectName } from '../work/repo';
import { isSecretKey, parseEnvText } from '../work/envFile';
import { registerSecret } from '../util/scrub';
import { projectSummary, ticketViews } from '../work/service';

const digest = (s: string) => createHash('sha256').update(s).digest();
const safeEqual = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));
const RESUMABLE = new Set(['interrupted', 'failed', 'blocked', 'completed_with_issues']);
const ARTIFACTS = { spec: 'spec.json', plan: 'plan.json', conventions: 'conventions.json', review: 'review.json', deploy: 'deploy.json', report: 'report.json' } as const;

function recordOperatorAction(f: Factory, kind: string, detail: string): void {
  for (const r of f.store.listRuns().filter((x) => x.status === 'running')) {
    f.store.addHumanInput(r.id, kind, detail);
    f.bus.emit(r.id, 'human_input', { kind, detail });
  }
}

export function createApp(f: Factory, opts: { token: string; uiDir?: string; reporterUnauthorized?: () => boolean; gh?: Gh; forkDeps?: ForkDeps }): Hono {
  const app = new Hono();

  app.onError((e, c) => c.json({ error: scrub(e.message) }, 500));

  app.use('/api/*', async (c, next) => {
    const host = (c.req.header('host') ?? '').split(':')[0];
    if (host !== '127.0.0.1' && host !== 'localhost') return c.json({ error: 'Forbidden host' }, 403);
    const given = c.req.header('x-factory-token') ?? c.req.query('token') ?? '';
    if (!safeEqual(given, opts.token)) return c.json({ error: 'Unauthorized' }, 401);
    await next();
  });

  const parse = async <T>(c: any, schema: z.ZodType<T, z.ZodTypeDef, any>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> => {
    const r = schema.safeParse(await c.req.json().catch(() => ({})));
    return r.success ? { ok: true, data: r.data } : { ok: false, res: c.json({ error: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }, 400) };
  };

  // ---- runs
  app.get('/api/runs', (c) => c.json(f.store.listRuns()));

  app.post('/api/runs', async (c) => {
    const p = await parse(c, z.object({ repo: z.string().min(1), requirement: z.string().min(3) }));
    if (!p.ok) return p.res;
    const { repo, requirement } = p.data;
    if (!/^(https?:\/\/|git@|ssh:\/\/)/.test(repo) && !existsSync(repo)) return c.json({ error: `Repository path not found: ${repo}` }, 400);
    let id: string;
    try { id = await f.runner.createRun({ repo, requirement }); } catch (e) { return c.json({ error: scrub((e as Error).message) }, 400); }
    void f.runner.execute(id).catch(() => { /* failures are recorded as run.failed events */ });
    return c.json({ id }, 202);
  });

  app.get('/api/runs/:id', (c) => {
    const id = c.req.param('id');
    const run = f.store.getRun(id);
    if (!run) return c.json({ error: 'Run not found' }, 404);
    const raw = Object.fromEntries(Object.entries(ARTIFACTS).map(([k, n]) => [k, f.artifacts.readRaw(id, n) ?? null]));
    return c.json({ run, ...raw, assumptions: f.store.listAssumptions(id), escalations: f.store.listEscalations(id), humanInputs: f.store.listHumanInputs(id), meter: f.store.meterTotals(id) });
  });

  app.post('/api/runs/:id/resume', (c) => {
    const run = f.store.getRun(c.req.param('id'));
    if (!run) return c.json({ error: 'Run not found' }, 404);
    if (run.status === 'running') return c.json({ error: 'Run is already running' }, 409);
    if (!RESUMABLE.has(run.status) && run.status !== 'queued') return c.json({ error: `Run is ${run.status}; nothing to resume` }, 409);
    void f.runner.execute(run.id).catch(() => {});
    return c.json({ id: run.id }, 202);
  });

  // Kept for the CLI and older clients. The UI creates an amendment ticket instead (POST /api/projects/:id/tickets with amend).
  app.post('/api/runs/:id/change', async (c) => {
    const run = f.store.getRun(c.req.param('id'));
    if (!run) return c.json({ error: 'Run not found' }, 404);
    const p = await parse(c, z.object({ text: z.string().min(3) }));
    if (!p.ok) return p.res;
    void f.runner.requestChange(run.id, p.data.text).catch((e) => f.bus.emit(run.id, 'change.failed', { error: (e as Error).message }));
    return c.json({ id: run.id }, 202);
  });

  // ---- projects and tickets (a project is a repository; a ticket is work on it that the scheduler picks up)
  const repoExists = (repo: string) => /^(https?:\/\/|git@|ssh:\/\/)/.test(repo) || existsSync(repo);
  const ticketText = (title: string, description: string) => (description.trim() ? `${title}\n\n${description.trim()}` : title);

  app.get('/api/projects', (c) => c.json(f.store.listProjects().map((p) => projectSummary(f, p))));

  /** Parse a pasted env, store it for the project and register its secret-looking values for redaction. */
  const applyEnv = (projectId: string, text: string, mode: 'merge' | 'replace') => {
    const r = parseEnvText(text);
    if (!r.ok) return r;
    for (const [k, v] of Object.entries(r.env)) if (isSecretKey(k)) registerSecret(v);
    return { ok: true as const, keys: f.store.setProjectEnv(projectId, r.env, mode) };
  };

  app.post('/api/projects', async (c) => {
    const p = await parse(c, z.object({ repo: z.string().trim().min(1), name: z.string().trim().min(1).max(80).optional(), env: z.string().max(70_000).optional(), fork: z.boolean().optional() }));
    if (!p.ok) return p.res;
    const e = p.data.env ? parseEnvText(p.data.env) : undefined;
    if (e && !e.ok) return c.json({ error: e.error }, 400); // before ensureProject: a bad paste creates nothing
    let repo = p.data.repo;
    if (p.data.fork) {
      try {
        const fk = await forkRepo(opts.gh ?? realGh, repo, opts.forkDeps);
        repo = fk.forkUrl;
        // Publish to the fork's main only; the original is recorded as the upstream so publishing refuses to push there.
        f.config.patch({ publish: { enabled: true, remote: 'origin', trunk: 'main', mode: 'trunk', mergeToTrunk: true, pushBranch: true, upstream: fk.upstream } });
        recordOperatorAction(f, 'config_edit', 'publish (fork)');
      } catch (err) { return c.json({ error: scrub((err as Error).message) }, 400); }
    } else if (!repoExists(repo)) return c.json({ error: `Repository path not found: ${repo}` }, 400);
    const { project, created } = f.store.ensureProject({ repo, name: p.data.name ?? projectName(repo) });
    if (p.data.env) applyEnv(project.id, p.data.env, 'merge');
    return c.json(projectSummary(f, f.store.getProject(project.id)!), created ? 201 : 200);
  });

  app.get('/api/projects/:id', (c) => {
    const project = f.store.getProject(c.req.param('id'));
    if (!project) return c.json({ error: 'Project not found' }, 404);
    return c.json({ project: projectSummary(f, project), tickets: ticketViews(f, project.id) });
  });

  app.patch('/api/projects/:id', async (c) => {
    const project = f.store.getProject(c.req.param('id'));
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const p = await parse(c, z.object({ paused: z.boolean() }));
    if (!p.ok) return p.res;
    f.store.setProjectPaused(project.id, p.data.paused);
    if (!p.data.paused) void f.scheduler.tick();
    return c.json(projectSummary(f, f.store.getProject(project.id)!));
  });

  app.put('/api/projects/:id/env', async (c) => {
    const project = f.store.getProject(c.req.param('id'));
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const p = await parse(c, z.object({ text: z.string().max(70_000), replace: z.boolean().default(false) }));
    if (!p.ok) return p.res;
    const r = applyEnv(project.id, p.data.text, p.data.replace ? 'replace' : 'merge');
    return r.ok ? c.json({ keys: r.keys }) : c.json({ error: r.error }, 400);
  });

  app.post('/api/projects/:id/tickets', async (c) => {
    const project = f.store.getProject(c.req.param('id'));
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const p = await parse(c, z.object({ title: z.string().trim().min(3).max(200), description: z.string().max(8000).default(''), amend: z.boolean().default(false) }));
    if (!p.ok) return p.res;
    const { title, description, amend } = p.data;
    if (!amend) {
      const item = f.store.createItem({ projectId: project.id, kind: 'ticket', title, description });
      void f.scheduler.tick();
      return c.json({ id: item.id, kind: 'ticket' }, 201);
    }
    const parent = currentTicket(ticketViews(f, project.id));
    if (!parent?.runId) return c.json({ error: 'No ticket is running or blocked on this project, so there is nothing to amend. Create a separate ticket.' }, 409);
    const runId = parent.runId;
    const item = f.store.createItem({ projectId: project.id, kind: 'amendment', title, description, parentId: parent.id });
    f.bus.emit(runId, 'amendment.created', { itemId: item.id, title });
    void f.runner.requestChange(runId, ticketText(title, description), item.id).catch((e) => {
      const msg = scrub((e as Error).message);
      f.store.updateItem(item.id, { status: 'failed', note: msg.slice(0, 300) });
      f.bus.emit(runId, 'change.failed', { itemId: item.id, error: msg });
    });
    return c.json({ id: item.id, kind: 'amendment' }, 202);
  });

  const blockedTicket = (id: string) => {
    const item = f.store.getItem(id);
    if (!item || item.kind !== 'ticket') return { error: 'Ticket not found', status: 404 as const };
    const run = item.runId ? f.store.getRun(item.runId) : undefined;
    if (itemStatus(item, run, item.runId ? f.runner.isActive(item.runId) : false) !== 'blocked') return { error: 'Only a blocked ticket can be retried or skipped', status: 409 as const };
    return { item, run };
  };

  app.post('/api/tickets/:id/retry', (c) => {
    const b = blockedTicket(c.req.param('id'));
    if ('error' in b) return c.json({ error: b.error }, b.status);
    if (b.run) {
      if (!RESUMABLE.has(b.run.status)) return c.json({ error: `Run is ${b.run.status}; nothing to resume` }, 409);
      void f.runner.execute(b.run.id).catch(() => {});
    } else {
      f.store.updateItem(b.item.id, { status: 'todo', note: null });
      void f.scheduler.tick();
    }
    return c.json({ id: b.item.id }, 202);
  });

  app.post('/api/tickets/:id/skip', (c) => {
    const b = blockedTicket(c.req.param('id'));
    if ('error' in b) return c.json({ error: b.error }, b.status);
    f.store.updateItem(b.item.id, { status: 'cancelled' });
    void f.scheduler.tick();
    return c.json({ id: b.item.id }, 202);
  });
  app.get('/api/projects/:id/board', (c) => { const b = projectBoardFor(f, c.req.param('id')); return b ? c.json(b) : c.json({ error: 'Project not found' }, 404); });

  app.get('/api/runs/:id/events', (c) => c.json(f.store.listEvents(c.req.param('id'), Number(c.req.query('after') ?? 0), 2000)));

  // ---- boards
  app.get('/api/runs/:id/board', (c) => { const b = boardFor(f, c.req.param('id')); return b ? c.json(b) : c.json({ error: 'Run not found' }, 404); });
  app.get('/api/board', (c) => c.json(workspaceFor(f)));
  app.get('/api/runs/:id/status', (c) => {
    const id = c.req.param('id');
    const s = statusFor(f, id); if (s === undefined) return c.json({ error: 'Run not found' }, 404);
    return c.text(s);
  });
  app.get('/api/runs/:id/tasks/:taskId', (c) => { const d = taskDetailFor(f, c.req.param('id'), c.req.param('taskId')); return d ? c.json(d) : c.json({ error: 'Task not found' }, 404); });
  app.get('/api/runs/:id/trace', (c) => {
    const id = c.req.param('id'); if (!f.store.getRun(id)) return c.json({ error: 'Run not found' }, 404);
    const events = f.store.listEvents(id, 0, 1_000_000);
    return c.json({ spans: buildTree(events), handoffs: handoffsOf(events), degraded: events.some((e) => e.type === 'trace.degraded') });
  });
  app.get('/api/runs/:id/trace/blob/:sha', (c) => {
    const body = f.blobs.get(c.req.param('id'), c.req.param('sha'));
    return body === undefined ? c.json({ error: 'Not found' }, 404) : c.text(body);
  });
  app.get('/api/runs/:id/tasks/:taskId/transcript', (c) => {
    const id = c.req.param('id'); if (!f.store.getRun(id)) return c.json({ error: 'Run not found' }, 404);
    return c.json({ items: buildTranscript(f.store.listEvents(id, 0, 1_000_000) as any, c.req.param('taskId')) });
  });
  app.get('/api/stream', (c) => streamSSE(c, async (stream) => {
    const unsub = f.bus.subscribe((e) => { void stream.writeSSE({ id: String(e.id), data: JSON.stringify({ id: e.id, runId: e.runId, type: e.type, ts: e.ts }) }); });
    stream.onAbort(unsub);
    while (!stream.aborted) { await stream.sleep(15000); await stream.writeSSE({ event: 'ping', data: '' }); }
  }));

  app.get('/api/runs/:id/stream', (c) => streamSSE(c, async (stream) => {
    const id = c.req.param('id');
    let last = Number(c.req.query('after') ?? 0);
    const send = async (e: FactoryEvent) => { if (e.id <= last) return; last = e.id; await stream.writeSSE({ id: String(e.id), data: JSON.stringify(e) }); };
    const unsub = f.bus.subscribe((e) => { if (e.runId === id) void send(e); });
    stream.onAbort(unsub);
    for (const e of f.store.listEvents(id, last, 5000)) await send(e);
    while (!stream.aborted) { await stream.sleep(15000); await stream.writeSSE({ event: 'ping', data: '' }); }
  }));

  app.post('/api/escalations/:id/answer', async (c) => {
    const p = await parse(c, z.object({ runId: z.string(), answer: z.string().min(1) }));
    if (!p.ok) return p.res;
    f.escalations.answer(Number(c.req.param('id')), p.data.runId, p.data.answer);
    return c.json({ ok: true });
  });

  // ---- config
  const hasKey = (n: string) => { const r = f.config.resolveModel(n, 'x', 'default'); return r.kind === 'claude-cli' || Boolean(r.apiKey); }; // the Claude CLI uses its own login
  const keysPresent = () => Object.fromEntries(Object.keys(f.config.get().providers).map((n) => [n, hasKey(n)]));

  app.get('/api/config', (c) => c.json({ config: publicConfig(f.config.get()), keys: keysPresent(), roles: ROLES, reveal: { on: f.config.get().revealMode, problems: revealProblems(f.config) }, reporterUnauthorized: opts.reporterUnauthorized?.() ?? false }));

  app.patch('/api/config', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const allowed = new Set(['limits', 'reporter', 'gates', 'deploy', 'fallback', 'publish', 'queue', 'pricing', 'team', 'revealMode', 'git', 'browser', 'verification']);
    const bad = Object.keys(body).filter((k) => !allowed.has(k));
    if (bad.length) return c.json({ error: `Not editable here: ${bad.join(', ')}` }, 400);
    const rep = body.reporter as Record<string, unknown> | undefined;
    if (rep && (rep.token === '***' || rep.token === '')) delete rep.token; // the masked echo must never overwrite the stored token
    try { f.config.patch(body); } catch (e) { return c.json({ error: scrub((e as Error).message) }, 400); }
    recordOperatorAction(f, 'config_edit', Object.keys(body).join(', '));
    return c.json({ config: publicConfig(f.config.get()) });
  });

  app.put('/api/providers/:name', async (c) => {
    const p = await parse(c, z.object({ baseUrl: z.string().url(), apiKeyEnv: z.string().optional(), apiKey: z.string().min(1).optional(), rpm: z.number().positive().optional(), kind: z.enum(['openai', 'claude-cli']).optional() }));
    if (!p.ok) return p.res;
    const name = c.req.param('name');
    if (!/^[a-z0-9_-]+$/i.test(name)) return c.json({ error: 'Provider names use letters, digits, - and _' }, 400);
    if (f.config.get().revealMode) { const why = forbiddenReason({ provider: name, model: '', baseUrl: p.data.baseUrl, kind: p.data.kind }); if (why) return c.json({ error: `Reveal mode refuses provider "${name}": ${why}.` }, 400); }
    f.config.patch({ providers: { [name]: p.data } }); // omitted apiKey keeps the stored one (deep merge)
    recordOperatorAction(f, 'provider_change', name);
    return c.json({ ok: true, keys: keysPresent() });
  });

  app.post('/api/presets/shared-qwen', async (c) => {
    const p = await parse(c, z.object({ baseUrl: z.string().url(), apiKey: z.string().min(1).optional(), model: z.string().min(1), contextTokens: z.number().int().positive().optional(), rpm: z.number().positive().optional() }));
    if (!p.ok) return p.res;
    if (f.config.get().revealMode) {
      const why = forbiddenReason({ provider: SHARED_QWEN, model: p.data.model, baseUrl: p.data.baseUrl, kind: 'openai' });
      if (why) return c.json({ error: `Reveal mode refuses ${SHARED_QWEN}:${p.data.model}: ${why}.` }, 400);
    }
    applySharedQwen(f.config, p.data);
    recordOperatorAction(f, 'provider_change', SHARED_QWEN);
    return c.json({ ok: true, keys: keysPresent() });
  });

  app.get('/api/providers/:name/models', async (c) => {
    const name = c.req.param('name');
    if (!f.config.get().providers[name]) return c.json({ error: 'Unknown provider' }, 404);
    const m = f.config.resolveModel(name, 'x', 'default');
    if (!f.backend.listModels) return c.json({ models: [] });
    try { return c.json({ models: await f.backend.listModels({ baseUrl: m.baseUrl, apiKey: m.apiKey }) }); }
    catch (e) { return c.json({ error: scrub((e as Error).message) }, 502); }
  });

  app.put('/api/models/:role', async (c) => {
    const role = c.req.param('role') as Role;
    if (!ROLES.includes(role)) return c.json({ error: `Unknown role "${role}"` }, 400);
    const p = await parse(c, z.object({ provider: z.string(), model: z.string().min(1) }));
    if (!p.ok) return p.res;
    if (!f.config.get().providers[p.data.provider]) return c.json({ error: `Unknown provider "${p.data.provider}"` }, 400);
    const resolved = f.config.resolveModel(p.data.provider, p.data.model, role);
    if (f.config.get().revealMode) { try { assertAllowed(resolved); } catch (e) { return c.json({ error: (e as Error).message }, 400); } }
    try {
      await f.backend.complete(resolved, { system: 'Reply with the single word ok.', messages: [{ role: 'user', content: 'ping' }], maxOutputTokens: 8 });
    } catch (e) { return c.json({ error: `Model check failed: ${scrub((e as Error).message)}` }, 400); }
    const caps = resolved.kind === 'claude-cli' ? { toolCalling: true, json: true, probedAt: Date.now() } : await probeModel(f.backend, resolved); // the CLI brings its own tools
    f.caps.set(resolved, caps);
    f.config.patch({ models: { [role]: { provider: p.data.provider, model: p.data.model } } });
    recordOperatorAction(f, 'model_switch', `${role} -> ${p.data.provider}:${p.data.model}`);
    return c.json({ ok: true, capabilities: caps });
  });

  // ---- UI (production build)
  if (opts.uiDir && existsSync(opts.uiDir)) {
    app.use('/assets/*', serveStatic({ root: opts.uiDir }));
    app.get('*', serveStatic({ root: opts.uiDir, path: 'index.html' }));
  }
  return app;
}
