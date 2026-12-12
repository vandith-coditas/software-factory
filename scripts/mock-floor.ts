/** A mock Factory Floor that applies the reporting guide's rules. Shared by the local and live Floor tests. */
import { createServer } from 'node:http';

export const PORT = 8787, TOKEN = 'ft_local_test_token';
const STATUSES = ['working', 'blocked', 'waiting_on_human', 'done'];
const LIMIT = 30;

export const startMock = () => new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(PORT, '127.0.0.1', ok); });
export const stopMock = () => server.close();

let stages: string[] = []; let stage: string | undefined; let status: string | undefined; let finished = false;
export const isFinished = () => finished;
export const log: { type: string; ts?: number; runId?: string; stage?: string; status?: string; now?: string; links?: unknown; progress?: unknown; tests?: unknown; reply: number; problems: string[] }[] = [];
const stamps: number[] = [];
export const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 40_000) req.destroy(); });
  req.on('end', () => {
    const reply = (code: number, o: object) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.method !== 'POST' || req.url !== '/v1/events') return reply(404, {});
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { log.push({ type: '?', reply: 401, problems: ['token missing or wrong'] }); return reply(401, {}); }
    const now = Date.now(); while (stamps.length && now - stamps[0]! > 60_000) stamps.shift();
    if (stamps.length >= LIMIT) { log.push({ type: '?', reply: 429, problems: ['over 30 a minute'] }); return reply(429, {}); }
    stamps.push(now);
    let m: any; const problems: string[] = [];
    try { m = JSON.parse(body); } catch { return reply(400, { problems: ['not JSON'] }); }
    if (body.length > 32 * 1024) problems.push('body over 32 KB');
    if (typeof m.type !== 'string') problems.push('type is required');
    if (m.stages !== undefined) {
      if (!Array.isArray(m.stages) || m.stages.length < 1 || m.stages.length > 20) problems.push('stages: 1 to 20 names');
      else if (new Set(m.stages).size !== m.stages.length) problems.push('stages: no repeats');
      else if (m.stages.some((s: unknown) => typeof s !== 'string' || s.length > 30)) problems.push('stages: names up to 30 characters');
      else stages = m.stages;
    }
    if (m.stage !== undefined && !stages.map((s) => s.toLowerCase()).includes(String(m.stage).toLowerCase())) problems.push(`stage "${m.stage}" is not in your stages`);
    if (m.status !== undefined && !STATUSES.includes(m.status)) problems.push(`status "${m.status}" is not one of ${STATUSES.join(', ')}`);
    if (m.now !== undefined && String(m.now).length > 200) problems.push('now is over 200 characters');
    if (m.links !== undefined) {
      if (typeof m.links !== 'object' || Array.isArray(m.links) || m.links === null) problems.push('links must be an object of name to URL');
      else if (Object.keys(m.links).length > 5) problems.push('links: up to 5');
      else if (Object.values(m.links).some((u) => !/^https?:\/\//.test(String(u)))) problems.push('links: URLs only');
    }
    const row = { type: m.type, runId: m.run_id, stage: m.stage, status: m.status, now: m.now, links: m.links, progress: m.progress, tests: m.tests };
    if (problems.length) { log.push({ ...row, reply: 400, problems }); return reply(400, { problems }); }
    if (m.stage) stage = m.stage; if (m.status) status = m.status;
    if (m.type === 'done') finished = true; else if (m.status === 'working') finished = false;
    log.push({ ...row, ts: Date.now(), reply: 202, problems: [] });
    reply(202, { stage, status, stages });
  });
});

