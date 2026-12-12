export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

export interface ApiClientOpts { getToken: () => string | undefined; baseUrl?: string; fetchFn?: typeof fetch }

export function createApiClient(o: ApiClientOpts) {
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = o.getToken();
    if (!token) throw new ApiError(401, 'No access token. Open the URL printed by `factory serve` (npm run factory -- serve; it ends with ?token=...).');
    const f = o.fetchFn ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    let res: Response;
    try {
      res = await f(`${o.baseUrl ?? ''}${path}`, { method, headers: { 'content-type': 'application/json', 'x-factory-token': token }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch { throw new ApiError(0, 'Cannot reach the factory server. Is `factory serve` running (npm run factory -- serve)?'); }
    const text = await res.text();
    const data = text ? JSON.parse(text) : undefined;
    if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`);
    return data as T;
  }
  async function text(path: string): Promise<string> {
    const token = o.getToken();
    if (!token) throw new ApiError(401, 'No access token.');
    const f = o.fetchFn ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    let res: Response;
    try { res = await f(`${o.baseUrl ?? ''}${path}`, { headers: { 'x-factory-token': token } }); } catch { throw new ApiError(0, 'Cannot reach the factory server. Is `factory serve` running (npm run factory -- serve)?'); }
    const body = await res.text();
    if (!res.ok) throw new ApiError(res.status, `Request failed (${res.status})`);
    return body;
  }
  return {
    getText: text,
    get: <T>(p: string) => request<T>('GET', p),
    post: <T>(p: string, b?: unknown) => request<T>('POST', p, b ?? {}),
    put: <T>(p: string, b?: unknown) => request<T>('PUT', p, b ?? {}),
    patch: <T>(p: string, b?: unknown) => request<T>('PATCH', p, b ?? {}),
  };
}
