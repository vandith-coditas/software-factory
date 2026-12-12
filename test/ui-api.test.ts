import { describe, it, expect } from 'vitest';
import { ApiError, createApiClient } from '../ui/src/api/client';

const res = (status: number, body: unknown) => ({ ok: status < 400, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });

describe('api client', () => {
  it('sends the token header and parses JSON', async () => {
    const seen: any[] = [];
    const api = createApiClient({ getToken: () => 'tok', fetchFn: (async (u: string, i: any) => { seen.push([u, i]); return res(200, { a: 1 }); }) as any });
    expect(await api.get('/api/x')).toEqual({ a: 1 });
    expect(seen[0][1].headers['x-factory-token']).toBe('tok');
  });
  it('REVIEW FOCUS 6: no token gives a guiding error, unreachable server gives a clear one', async () => {
    const noToken = createApiClient({ getToken: () => undefined, fetchFn: (async () => res(200, {})) as any });
    await expect(noToken.get('/api/x')).rejects.toMatchObject({ status: 401, message: expect.stringMatching(/factory serve/) });
    const down = createApiClient({ getToken: () => 't', fetchFn: (async () => { throw new TypeError('fetch failed'); }) as any });
    await expect(down.get('/api/x')).rejects.toMatchObject({ status: 0, message: expect.stringMatching(/Cannot reach/) });
  });
  it('surfaces the server error message', async () => {
    const api = createApiClient({ getToken: () => 't', fetchFn: (async () => res(400, { error: 'Model check failed: nope' })) as any });
    await expect(api.put('/api/models/builder', {})).rejects.toBeInstanceOf(ApiError);
    await expect(api.put('/api/models/builder', {})).rejects.toThrow('Model check failed: nope');
  });
  it('handles empty bodies', async () => {
    const api = createApiClient({ getToken: () => 't', fetchFn: (async () => res(202, undefined)) as any });
    expect(await api.post('/api/x', {})).toBeUndefined();
  });
});
