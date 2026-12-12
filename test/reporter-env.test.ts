import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService, publicConfig } from '../src/config/service';
import { Store } from '../src/store/store';
import { EventBus } from '../src/events/bus';
import { Reporter } from '../src/reporter/reporter';

const ENV = { FACTORY_FLOOR_URL: 'http://floor.test:8787/v1/events', FACTORY_FLOOR_TOKEN: 'ft_secret_env_token' };
const cfg = (env: Record<string, string>) => new ConfigService({ dir: mkdtempSync(join(tmpdir(), 'renv-')), env });

describe('Factory Floor settings from the environment', () => {
  it('uses FACTORY_FLOOR_URL and FACTORY_FLOOR_TOKEN when the config files leave them unset', () => {
    expect(cfg(ENV).reporterTarget()).toEqual({ url: ENV.FACTORY_FLOOR_URL, token: ENV.FACTORY_FLOOR_TOKEN });
  });
  it('a value saved in the settings wins over the environment', () => {
    const c = cfg(ENV); c.patch({ reporter: { url: 'http://saved/api', token: 'saved' } });
    expect(c.reporterTarget()).toEqual({ url: 'http://saved/api', token: 'saved' });
  });
  it('is unset with neither, and ignores blank variables', () => {
    expect(cfg({}).reporterTarget()).toEqual({ url: null, token: null });
    expect(cfg({ FACTORY_FLOOR_URL: '  ', FACTORY_FLOOR_TOKEN: '' }).reporterTarget()).toEqual({ url: null, token: null });
  });
  it('never puts the environment token into the config the API shows', () => {
    const c = cfg(ENV);
    expect(JSON.stringify(c.get())).not.toContain(ENV.FACTORY_FLOOR_TOKEN);
    expect(JSON.stringify(publicConfig(c.get()))).not.toContain(ENV.FACTORY_FLOOR_TOKEN);
  });
  it('the reporter sends to the environment URL with the environment token as the Bearer header', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'renv-')); const sent: { url: string; auth: string; type: string }[] = [];
    const config = new ConfigService({ dir, env: ENV });
    const store = new Store(join(dir, 'f.db')); const bus = new EventBus(store);
    const runId = store.createRun({ repo: '', requirement: 'r', workdir: '', branch: 'b' }).id; store.updateRun(runId, { status: 'running', stage: 'build' });
    const fetchFn = (async (u: string, i: any) => { sent.push({ url: u, auth: i.headers.Authorization, type: JSON.parse(i.body).type }); return { ok: true, status: 202 }; }) as any;
    expect(await new Reporter({ store, bus, config, fetchFn }).send(runId)).toBe(true);
    expect(sent.map((s) => s.type)).toEqual(['pipeline', 'heartbeat']);
    expect(sent.every((s) => s.url === ENV.FACTORY_FLOOR_URL && s.auth === `Bearer ${ENV.FACTORY_FLOOR_TOKEN}`)).toBe(true);
    expect(JSON.stringify(store.listEvents(runId, 0, 1000))).not.toContain(ENV.FACTORY_FLOOR_TOKEN);
  });
});
