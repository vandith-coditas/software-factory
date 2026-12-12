import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Assumption } from '../schemas';
import { normalizeRepo } from '../work/repo';

const req = createRequire(import.meta.url);
const { DatabaseSync: Db } = req('node:sqlite') as typeof import('node:sqlite');

const DDL = `
CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, repo TEXT, requirement TEXT, status TEXT, stage TEXT, branch TEXT, workdir TEXT, created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, ts INTEGER, type TEXT, data TEXT);
CREATE INDEX IF NOT EXISTS ev_run ON events(run_id, id);
CREATE TABLE IF NOT EXISTS meter(id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, ts INTEGER, role TEXT, provider TEXT, model TEXT, label TEXT, in_tokens INTEGER, out_tokens INTEGER, ms INTEGER);
CREATE TABLE IF NOT EXISTS assumptions(id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, ts INTEGER, what TEXT, why TEXT, alternative TEXT, reverse TEXT);
CREATE TABLE IF NOT EXISTS escalations(id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, ts INTEGER, task_id TEXT, kind TEXT, reason TEXT, status TEXT, answer TEXT);
CREATE TABLE IF NOT EXISTS human_inputs(id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, ts INTEGER, kind TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, name TEXT, repo TEXT, repo_key TEXT UNIQUE, paused INTEGER DEFAULT 0, env_json TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS work_items(id TEXT PRIMARY KEY, project_id TEXT, kind TEXT, title TEXT, description TEXT, status TEXT, parent_id TEXT, run_id TEXT, note TEXT, created_at INTEGER);
CREATE INDEX IF NOT EXISTS wi_project ON work_items(project_id);
`;

export interface RunRow {
  id: string; repo: string; requirement: string; status: string; stage: string;
  branch: string; workdir: string; createdAt: number; updatedAt: number; projectId?: string; itemId?: string;
}
export interface ProjectRow { id: string; name: string; repo: string; paused: boolean; createdAt: number; envKeys: string[] }
export type ItemKind = 'ticket' | 'amendment';
export type ItemStatus = 'todo' | 'active' | 'cancelled' | 'applied' | 'failed';
export interface ItemRow { id: string; projectId: string; kind: ItemKind; title: string; description: string; status: ItemStatus; parentId?: string; runId?: string; note?: string; createdAt: number }
export interface EventRow { id: number; runId: string; ts: number; type: string; data: Record<string, unknown> }
export interface EscalationRow { id: number; runId: string; ts: number; taskId: string; kind: string; reason: string; status: string; answer: string | null }

const mapRun = (r: any): RunRow => ({
  id: r.id, repo: r.repo, requirement: r.requirement, status: r.status, stage: r.stage,
  branch: r.branch, workdir: r.workdir, createdAt: r.created_at, updatedAt: r.updated_at,
  projectId: r.project_id ?? undefined, itemId: r.item_id ?? undefined,
});
const mapProject = (r: any): ProjectRow => ({ id: r.id, name: r.name, repo: r.repo, paused: Boolean(r.paused), createdAt: r.created_at, envKeys: Object.keys(JSON.parse(r.env_json ?? '{}')).sort() });
const mapItem = (r: any): ItemRow => ({ id: r.id, projectId: r.project_id, kind: r.kind, title: r.title, description: r.description, status: r.status, parentId: r.parent_id ?? undefined, runId: r.run_id ?? undefined, note: r.note ?? undefined, createdAt: r.created_at });
const newId = (p: string) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export class Store {
  private db: DatabaseSync;
  constructor(file: string) {
    mkdirSync(dirname(file), { recursive: true });
    this.db = new Db(file);
    this.db.exec('PRAGMA journal_mode=WAL;');
    this.db.exec(DDL);
    this.migrate();
  }

  /** Databases created before projects existed get the two link columns on runs. */
  private migrate(): void {
    const cols = (this.db.prepare('PRAGMA table_info(runs)').all() as { name: string }[]).map((c) => c.name);
    for (const c of ['project_id', 'item_id']) if (!cols.includes(c)) this.db.exec(`ALTER TABLE runs ADD COLUMN ${c} TEXT`);
    const pcols = (this.db.prepare('PRAGMA table_info(projects)').all() as { name: string }[]).map((c) => c.name);
    if (!pcols.includes('env_json')) this.db.exec('ALTER TABLE projects ADD COLUMN env_json TEXT');
  }

  createRun(i: { repo: string; requirement: string; workdir: string; branch: string; projectId?: string; itemId?: string }): RunRow {
    const id = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const now = Date.now();
    this.db.prepare('INSERT INTO runs(id,repo,requirement,status,stage,branch,workdir,created_at,updated_at,project_id,item_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, i.repo, i.requirement, 'queued', 'created', i.branch, i.workdir, now, now, i.projectId ?? null, i.itemId ?? null);
    return this.getRun(id)!;
  }
  getRun(id: string): RunRow | undefined {
    const r = this.db.prepare('SELECT * FROM runs WHERE id=?').get(id);
    return r ? mapRun(r) : undefined;
  }
  listRuns(): RunRow[] { return this.db.prepare('SELECT * FROM runs ORDER BY created_at DESC').all().map(mapRun); }
  updateRun(id: string, p: { status?: string; stage?: string }): void {
    const cur = this.getRun(id); if (!cur) return;
    this.db.prepare('UPDATE runs SET status=?, stage=?, updated_at=? WHERE id=?').run(p.status ?? cur.status, p.stage ?? cur.stage, Date.now(), id);
  }
  markInterrupted(): void { this.db.exec("UPDATE runs SET status='interrupted' WHERE status='running'"); }

  ensureProject(i: { repo: string; name: string }): { project: ProjectRow; created: boolean } {
    const key = normalizeRepo(i.repo);
    const hit = this.db.prepare('SELECT * FROM projects WHERE repo_key=?').get(key);
    if (hit) return { project: mapProject(hit), created: false };
    const id = newId('prj');
    this.db.prepare('INSERT INTO projects(id,name,repo,repo_key,paused,created_at) VALUES (?,?,?,?,0,?)').run(id, i.name, i.repo.trim(), key, Date.now());
    return { project: this.getProject(id)!, created: true };
  }
  getProject(id: string): ProjectRow | undefined { const r = this.db.prepare('SELECT * FROM projects WHERE id=?').get(id); return r ? mapProject(r) : undefined; }
  listProjects(): ProjectRow[] { return this.db.prepare('SELECT * FROM projects ORDER BY created_at, rowid').all().map(mapProject); }
  setProjectPaused(id: string, paused: boolean): void { this.db.prepare('UPDATE projects SET paused=? WHERE id=?').run(paused ? 1 : 0, id); }
  getProjectEnv(id: string): Record<string, string> {
    const r = this.db.prepare('SELECT env_json FROM projects WHERE id=?').get(id) as { env_json?: string | null } | undefined;
    return r?.env_json ? (JSON.parse(r.env_json) as Record<string, string>) : {};
  }
  /** Returns the resulting variable names. Values are never returned by anything except getProjectEnv, which only the runner calls. */
  setProjectEnv(id: string, env: Record<string, string>, mode: 'merge' | 'replace'): string[] {
    const next = mode === 'replace' ? { ...env } : { ...this.getProjectEnv(id), ...env };
    this.db.prepare('UPDATE projects SET env_json=? WHERE id=?').run(JSON.stringify(next), id);
    return Object.keys(next).sort();
  }

  createItem(i: { projectId: string; kind: ItemKind; title: string; description: string; parentId?: string }): ItemRow {
    const id = newId(i.kind === 'ticket' ? 'tkt' : 'amd');
    this.db.prepare('INSERT INTO work_items(id,project_id,kind,title,description,status,parent_id,run_id,note,created_at) VALUES (?,?,?,?,?,?,?,NULL,NULL,?)')
      .run(id, i.projectId, i.kind, i.title, i.description, 'todo', i.parentId ?? null, Date.now());
    return this.getItem(id)!;
  }
  getItem(id: string): ItemRow | undefined { const r = this.db.prepare('SELECT * FROM work_items WHERE id=?').get(id); return r ? mapItem(r) : undefined; }
  listItems(projectId: string): ItemRow[] { return this.db.prepare('SELECT * FROM work_items WHERE project_id=? ORDER BY rowid').all(projectId).map(mapItem); }
  updateItem(id: string, p: { status?: ItemStatus; runId?: string; note?: string | null }): void {
    const cur = this.getItem(id); if (!cur) return;
    this.db.prepare('UPDATE work_items SET status=?, run_id=?, note=? WHERE id=?')
      .run(p.status ?? cur.status, p.runId ?? cur.runId ?? null, 'note' in p ? (p.note ?? null) : (cur.note ?? null), id);
  }

  addEvent(runId: string, type: string, data: object, ts = Date.now()): number {
    return Number(this.db.prepare('INSERT INTO events(run_id,ts,type,data) VALUES (?,?,?,?)').run(runId, ts, type, JSON.stringify(data)).lastInsertRowid);
  }
  listEvents(runId: string, afterId = 0, limit = 500): EventRow[] {
    return this.db.prepare('SELECT * FROM events WHERE run_id=? AND id>? ORDER BY id LIMIT ?').all(runId, afterId, limit)
      .map((r: any) => ({ id: r.id, runId: r.run_id, ts: r.ts, type: r.type, data: JSON.parse(r.data) }));
  }

  addMeter(m: { runId: string; role: string; provider: string; model: string; label: string; inputTokens: number; outputTokens: number; ms: number }): void {
    this.db.prepare('INSERT INTO meter(run_id,ts,role,provider,model,label,in_tokens,out_tokens,ms) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(m.runId, Date.now(), m.role, m.provider, m.model, m.label, m.inputTokens, m.outputTokens, m.ms);
  }
  meterTotals(runId: string): { inputTokens: number; outputTokens: number; calls: number; ms: number } {
    const r: any = this.db.prepare('SELECT COALESCE(SUM(in_tokens),0) i, COALESCE(SUM(out_tokens),0) o, COUNT(*) c, COALESCE(SUM(ms),0) m FROM meter WHERE run_id=?').get(runId);
    return { inputTokens: r.i, outputTokens: r.o, calls: r.c, ms: r.m };
  }

  meterByLabel(runId: string): { label: string; inputTokens: number; outputTokens: number; calls: number }[] {
    return this.db.prepare('SELECT label, SUM(in_tokens) i, SUM(out_tokens) o, COUNT(*) c FROM meter WHERE run_id=? GROUP BY label ORDER BY MIN(id)').all(runId)
      .map((r: any) => ({ label: r.label, inputTokens: r.i, outputTokens: r.o, calls: r.c }));
  }

  meterDetail(runId: string): MeterDetailRow[] {
    return this.db.prepare('SELECT label, provider, model, SUM(in_tokens) i, SUM(out_tokens) o, COUNT(*) c FROM meter WHERE run_id=? GROUP BY label, provider, model ORDER BY MIN(id)').all(runId)
      .map((r: any) => ({ label: r.label, provider: r.provider, model: r.model, inputTokens: r.i, outputTokens: r.o, calls: r.c }));
  }

  meterByModel(runId: string): { provider: string; model: string; inputTokens: number; outputTokens: number; calls: number }[] {
    return this.db.prepare('SELECT provider, model, SUM(in_tokens) i, SUM(out_tokens) o, COUNT(*) c FROM meter WHERE run_id=? GROUP BY provider, model ORDER BY MIN(id)').all(runId)
      .map((r: any) => ({ provider: r.provider, model: r.model, inputTokens: r.i, outputTokens: r.o, calls: r.c }));
  }

  addAssumption(runId: string, a: Assumption): void {
    this.db.prepare('INSERT INTO assumptions(run_id,ts,what,why,alternative,reverse) VALUES (?,?,?,?,?,?)').run(runId, Date.now(), a.what, a.why, a.alternative, a.reverse);
  }
  listAssumptions(runId: string): Assumption[] {
    return this.db.prepare('SELECT what,why,alternative,reverse FROM assumptions WHERE run_id=? ORDER BY id').all(runId) as unknown as Assumption[];
  }

  addEscalation(runId: string, e: { taskId: string; kind: string; reason: string }): number {
    return Number(this.db.prepare('INSERT INTO escalations(run_id,ts,task_id,kind,reason,status,answer) VALUES (?,?,?,?,?,?,NULL)').run(runId, Date.now(), e.taskId, e.kind, e.reason, 'open').lastInsertRowid);
  }
  listEscalations(runId: string): EscalationRow[] {
    return this.db.prepare('SELECT * FROM escalations WHERE run_id=? ORDER BY id').all(runId)
      .map((r: any) => ({ id: r.id, runId: r.run_id, ts: r.ts, taskId: r.task_id, kind: r.kind, reason: r.reason, status: r.status, answer: r.answer }));
  }
  answerEscalation(id: number, answer: string): void {
    this.db.prepare("UPDATE escalations SET answer=?, status='answered' WHERE id=?").run(answer, id);
  }
  escalationAnswer(runId: string, taskId: string): string | undefined {
    const r: any = this.db.prepare("SELECT answer FROM escalations WHERE run_id=? AND task_id=? AND status='answered' ORDER BY id DESC LIMIT 1").get(runId, taskId);
    return r?.answer ?? undefined;
  }

  addHumanInput(runId: string, kind: string, detail: string): void {
    this.db.prepare('INSERT INTO human_inputs(run_id,ts,kind,detail) VALUES (?,?,?,?)').run(runId, Date.now(), kind, detail);
  }
  countHumanInputs(runId: string): number {
    return (this.db.prepare('SELECT COUNT(*) c FROM human_inputs WHERE run_id=?').get(runId) as any).c;
  }
  listHumanInputs(runId: string): { ts: number; kind: string; detail: string }[] {
    return this.db.prepare('SELECT ts,kind,detail FROM human_inputs WHERE run_id=? ORDER BY id').all(runId) as any;
  }
}

export interface MeterDetailRow { label: string; provider: string; model: string; inputTokens: number; outputTokens: number; calls: number }
