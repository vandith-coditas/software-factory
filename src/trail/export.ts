import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Factory } from '../factory';
import { buildTranscript } from '../observability/transcript';
import { STAGES } from '../reporter/floor';
import type { RunRow } from '../store/store';
import { git } from '../tools/git';
import { scrub } from '../util/scrub';
import { README_BEGIN, README_END, renderFactoryMd, renderReadmeBlock, type RunSummary } from './factoryMd';

export class TrailError extends Error {}

type Deps = Pick<Factory, 'store' | 'artifacts' | 'blobs' | 'config'>;

const KEY_SHAPES: RegExp[] = [/\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bsk-[A-Za-z0-9_-]{20,}/, /\bgsk_[A-Za-z0-9]{20,}/, /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bAKIA[0-9A-Z]{16}\b/];
/** A key-shaped string that survived scrubbing. The export fails rather than commit it. */
export function findSecrets(text: string): string | undefined {
  for (const re of KEY_SHAPES) { const m = re.exec(text); if (m) return `${re.source.slice(0, 24)}...`; }
  return undefined;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…[truncated ${s.length - n} chars]` : s);
const raw = (d: Deps, runId: string, name: string): any => { try { return d.artifacts.readRaw(runId, name); } catch { return undefined; } };

export function summarize(d: Deps, run: RunRow): RunSummary {
  const plan = raw(d, run.id, 'plan.json'); const verify = raw(d, run.id, 'verify/final.json'); const review = raw(d, run.id, 'review.json'); const conv = raw(d, run.id, 'conventions.json');
  return {
    runId: run.id, requirement: run.requirement, status: run.status, branch: run.branch,
    tasks: (plan?.tasks ?? []).map((t: any) => ({ id: t.id, title: t.title, status: t.status, note: t.note })),
    tests: verify?.tests ?? { passed: 0, failed: 0 },
    testCommands: [conv?.commands?.test, conv?.commands?.build].filter(Boolean),
    gates: (review?.gates ?? []).map((g: any) => ({ name: g.name, passed: g.passed })),
    hiddenTests: d.config.get().limits.hiddenTests,
    assumptions: d.store.listAssumptions(run.id).map((a) => ({ what: a.what, why: a.why, alternative: a.alternative })),
    escalations: d.store.listEscalations(run.id).map((e) => ({ taskId: e.taskId, reason: e.reason, answer: e.answer, status: e.status })),
    humanInputs: d.store.listHumanInputs(run.id).map((h) => ({ kind: h.kind, detail: h.detail })),
    models: d.store.meterByModel(run.id),
    stages: [...STAGES],
  };
}

/** Agent log: prompts, thoughts, tool calls and checks per task, in order. Hidden tests and the tester are never included. */
function agentLog(d: Deps, run: RunRow, taskIds: string[]): { log: string; prompts: Map<string, string> } {
  const events = d.store.listEvents(run.id, 0, 1_000_000) as any[];
  const prompts = new Map<string, string>(); const lines: string[] = [`# Agent log for run ${run.id}`, ''];
  for (const id of taskIds) {
    lines.push(`## Task ${id}`, '');
    for (const it of buildTranscript(events, id)) {
      if (it.from === 'tester' || it.to === 'tester' || /hidden/i.test(it.title)) continue;
      const blob = it.blob ? d.blobs.get(run.id, it.blob) : undefined;
      if (it.kind === 'prompt' && blob) prompts.set(id, `${prompts.get(id) ?? ''}${prompts.has(id) ? '\n\n---\n\n' : ''}${blob}`);
      lines.push(`- [${it.kind}] ${it.title}${it.ok === false ? ' (failed)' : ''}`);
      if (blob && it.kind !== 'prompt') lines.push('', '  ```', ...clip(blob, 1500).split('\n').map((l) => `  ${l}`), '  ```', '');
    }
    lines.push('');
  }
  return { log: lines.join('\n'), prompts };
}

function write(files: Map<string, string>, path: string, text: string) { files.set(path, scrub(text)); }

/**
 * Write factory-logs/, FACTORY.md and the README block into the run's working tree and commit them as the factory.
 * Touches only those three paths, is idempotent, scrubs everything, and fails (writing nothing) if a key-shaped string remains.
 */
export async function exportTrail(d: Deps, run: RunRow): Promise<{ commit: string | null; paths: string[] }> {
  const cwd = run.workdir;
  const files = new Map<string, string>();
  const summary = summarize(d, run);
  const { log, prompts } = agentLog(d, run, summary.tasks.map((t) => t.id));
  const dir = `factory-logs/${run.id}`;
  write(files, `${dir}/summary.json`, JSON.stringify(summary, null, 2));
  write(files, `${dir}/agent-log.md`, log);
  for (const [id, text] of prompts) write(files, `${dir}/prompts/${id.replace(/[^A-Za-z0-9._-]/g, '_')}.md`, `# Prompt(s) for task ${id}\n\n${text}`);
  const events = (d.store.listEvents(run.id, 0, 1_000_000) as any[]).filter((e) => !/hidden|tester/i.test(JSON.stringify([e.type, e.data?.kind, e.data?.from, e.data?.to])));
  write(files, `${dir}/events.jsonl`, events.map((e) => JSON.stringify({ ts: e.ts, type: e.type, data: e.data })).join('\n') + '\n');

  // FACTORY.md covers every run whose summary is in the tree (earlier tickets came with the clone) plus this one.
  const all = new Map<string, RunSummary>();
  const logs = join(cwd, 'factory-logs');
  if (existsSync(logs)) for (const r of readdirSync(logs)) { const p = join(logs, r, 'summary.json'); if (r !== run.id && existsSync(p)) { try { all.set(r, JSON.parse(readFileSync(p, 'utf8'))); } catch { /* a damaged summary is skipped */ } } }
  all.set(run.id, summary);
  const runs = [...all.values()];
  write(files, 'FACTORY.md', renderFactoryMd(runs));

  const spec = raw(d, run.id, 'spec.json');
  const readmePath = join(cwd, 'README.md');
  const existing = existsSync(readmePath) ? readFileSync(readmePath, 'utf8') : '';
  const block = scrub(renderReadmeBlock(runs, spec?.title ?? summary.requirement.split('\n')[0], summary.tasks.filter((t) => t.status === 'done').map((t) => t.title)));
  const re = new RegExp(`${README_BEGIN}[\\s\\S]*?${README_END}`);
  const nl = existing.includes('\r\n') ? '\r\n' : '\n';
  const readme = re.test(existing) ? existing.replace(re, () => block.replace(/\n/g, nl)) : `${existing.replace(/\s+$/, '')}${existing ? `${nl}${nl}` : ''}${block.replace(/\n/g, nl)}${nl}`;
  files.set('README.md', readme);

  for (const [p, text] of files) { const hit = findSecrets(text); if (hit) throw new TrailError(`Trail export blocked: ${p} contains a key-shaped string (${hit}). Nothing was written.`); }
  for (const [p, text] of files) { const abs = join(cwd, p); mkdirSync(dirname(abs), { recursive: true }); if (!existsSync(abs) || readFileSync(abs, 'utf8') !== text) writeFileSync(abs, text); }

  const paths = ['factory-logs', 'FACTORY.md', 'README.md'];
  await git(cwd, ['add', '--', ...paths]);
  const staged = (await git(cwd, ['diff', '--cached', '--name-only'])).trim();
  if (!staged) return { commit: null, paths };
  await git(cwd, ['commit', '-q', '-m', `docs: factory trail for run ${run.id}`, '--only', '--', ...paths]);
  return { commit: await git(cwd, ['rev-parse', 'HEAD']), paths };
}
