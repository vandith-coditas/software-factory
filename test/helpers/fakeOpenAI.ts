import { createServer } from 'node:http';

export interface FakeReply { status?: number; headers?: Record<string, string>; message?: { content?: string; tool_calls?: { id: string; name: string; arguments: string }[] }; error?: string }
type Script = (req: { n: number; body: any }) => FakeReply | Promise<FakeReply>;

export async function startFakeOpenAI(script: Script) {
  const requests: any[] = []; let n = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'GET' && req.url?.endsWith('/models')) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'fake-qwen' }] })); return; }
    const body = raw ? JSON.parse(raw) : {}; requests.push({ body, auth: req.headers.authorization });
    const r = await script({ n: n++, body });
    res.statusCode = r.status ?? 200;
    for (const [k, v] of Object.entries(r.headers ?? {})) res.setHeader(k, v);
    res.setHeader('content-type', 'application/json');
    if (r.status && r.status >= 400) { res.end(JSON.stringify({ error: { message: r.error ?? 'error', type: 'x' } })); return; }
    const m = r.message ?? { content: '' };
    res.end(JSON.stringify({
      id: 'cmpl-' + n, object: 'chat.completion', created: 0, model: body.model ?? 'fake-qwen',
      choices: [{ index: 0, finish_reason: m.tool_calls?.length ? 'tool_calls' : 'stop', message: { role: 'assistant', content: m.content ?? null, ...(m.tool_calls ? { tool_calls: m.tool_calls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.arguments } })) } : {}) } }],
      usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
    }));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as any).port;
  return { url: `http://127.0.0.1:${port}/v1`, requests, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}
