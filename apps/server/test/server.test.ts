import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type Health } from '../src/app.ts';
import type { Config } from '../src/config.ts';
import { silentLogger } from '../src/logger.ts';
import { type RunningServer, startServer, VERSION } from '../src/server.ts';
import { body, cleanups, runCleanups, tempConfig } from './helpers.ts';

afterEach(runCleanups);

async function start(config: Config, options: { seed?: null } = {}): Promise<RunningServer> {
  const server = await startServer(config, { log: silentLogger, ...options });
  cleanups.push(() => server.close());
  return server;
}

describe('/healthz', () => {
  const app = (h: Health) => createApp({ version: '9.9.9', health: () => h, log: silentLogger });

  it('is 503 while starting and after a failed start', async () => {
    const starting = await app({ status: 'starting' }).request('/healthz');
    expect(starting.status).toBe(503);
    expect(await starting.json()).toEqual({ status: 'starting', version: '9.9.9' });

    const failed = await app({ status: 'failed', reason: 'startup_failed' }).request('/healthz');
    expect(failed.status).toBe(503);
  });

  it('is 200 only when ready', async () => {
    const res = await app({ status: 'ready', migrationsApplied: 2 }).request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ready', version: '9.9.9' });
  });

  it('answers unknown routes with JSON 404', async () => {
    const res = await app({ status: 'starting' }).request('/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('serves the first-run setup page', async () => {
    const res = await app({ status: 'starting' }).request('/setup');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('Set up RailTally');
  });

  it('sends security headers', async () => {
    const res = await app({ status: 'starting' }).request('/healthz');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
  });
});

describe('startServer', () => {
  it('creates and migrates a new database, then reports ready over HTTP', async () => {
    const config = tempConfig();
    const server = await start(config);

    expect(existsSync(config.dbPath)).toBe(true);
    const res = await fetch(`${server.url}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ready', version: VERSION });
    expect(server.db()).not.toBeNull();
  });

  it('issues a setup token only while no user exists', async () => {
    const server = await start(tempConfig());
    expect(server.setupToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('starts again on an up-to-date database without migrating or backing up', async () => {
    const config = tempConfig();
    const first = await startServer(config, { log: silentLogger });
    await first.close();

    const second = await start(config);
    expect(second.health()).toEqual({ status: 'ready', migrationsApplied: 0 });
    expect(existsSync(config.backupDir)).toBe(false);
  });

  it('reports failed (503) instead of crashing when the database cannot be opened', async () => {
    const config = tempConfig();
    // A folder where the database file should be makes opening it fail.
    const server = await start({ ...config, dbPath: config.dataDir });
    expect(server.health()).toEqual({ status: 'failed', reason: 'startup_failed' });
    const res = await fetch(`${server.url}/healthz`);
    expect(res.status).toBe(503);
    // Login endpoints don't touch a database that failed to start.
    expect((await fetch(`${server.url}/api/auth/status`)).status).toBe(503);
  });

  it('refuses an unsafe data folder before listening', async () => {
    const config = tempConfig();
    const cloudDir = join(config.dataDir, 'Dropbox', 'railtally');
    await expect(
      startServer({ ...config, dataDir: cloudDir, dbPath: join(cloudDir, 'x.sqlite') }, { log: silentLogger }),
    ).rejects.toThrow(/cloud-sync folder/);
  });
});

describe('setup window at startup', () => {
  it('opens for the configured minutes on a fresh install, or not at all when set to 0', async () => {
    const open = await start(tempConfig({ setupWindowMinutes: 30 }));
    const openStatus = await body(fetch(`${open.url}/api/auth/status`));
    expect(openStatus.setup.windowOpen).toBe(true);
    expect(openStatus.setup.windowMinutes).toBe(30);
    expect(openStatus.setup.windowEndsAt).toBeGreaterThan(Date.now() + 29 * 60_000);

    const closed = await start(tempConfig({ setupWindowMinutes: 0 }));
    const closedStatus = await body(fetch(`${closed.url}/api/auth/status`));
    expect(closedStatus.setup).toEqual({ windowOpen: false, windowEndsAt: null, windowMinutes: 0, always: false });
    expect(closed.setupToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Without the token, setup is refused.
    const refused = await fetch(`${closed.url}/api/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: closed.url },
      body: JSON.stringify({
        method: 'local',
        username: 'intruder',
        password: 'a long enough password',
        collectionName: 'Mine now',
        baseCurrency: 'USD',
      }),
    });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toBe('setup_token_required');
  });

  it('desktop app: no token in the app window (its header), the token anywhere else', async () => {
    const key = 'k'.repeat(43);
    const desk = await start(tempConfig({ desktop: { setupKey: key }, setupWindowMinutes: 0 }), { seed: null });
    const port = new URL(desk.url).port;
    const app = `http://127.0.0.1:${port}`;
    const setup = (key?: string) =>
      fetch(`${desk.url}/api/setup`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:8080',
          ...(key ? { 'x-railtally-desktop-key': key } : {}),
        },
        body: JSON.stringify({
          method: 'local',
          username: 'ada',
          password: 'a long enough password',
          collectionName: 'Trains',
          baseCurrency: 'USD',
        }),
      });

    const other = await body(fetch(`${app}/api/auth/status`));
    expect(other.setup).toMatchObject({ windowOpen: false, always: false });
    expect((await setup()).status).toBe(403);
    expect((await setup('wrong')).status).toBe(403);
    const mine = await body(fetch(`${app}/api/auth/status`, { headers: { 'x-railtally-desktop-key': key } }));
    expect(mine.setup).toMatchObject({ windowOpen: true, always: true });
    expect((await setup(key)).status).toBe(201);
  });

  it('desktop app: answers only requests addressed to this computer (no DNS rebinding)', async () => {
    const desk = await start(tempConfig({ desktop: { setupKey: 'k'.repeat(43) } }), { seed: null });
    const port = new URL(desk.url).port;
    expect((await fetch(`${desk.url}/healthz`)).status).toBe(200);
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, path: '/healthz', headers: { host: `evil.example:${port}` } },
        (res) => resolve(res.statusCode ?? 0),
      );
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(421);
  });
});

describe('seed data', () => {
  const seedV1 = {
    version: 'test-v1',
    files: { 'manufacturers.csv': 'global_key,name,aliases\nmfr:kato,Kato,Kato USA\nmfr:atlas,Atlas,\n' },
  };
  const seedV2 = {
    version: 'test-v2',
    files: { 'manufacturers.csv': 'global_key,name,aliases\nmfr:kato,Kato,Kato USA|Sekisui\nmfr:atlas,Atlas,\n' },
  };

  it('loads into the first collection at setup, and newer seeds apply at startup', async () => {
    const config = tempConfig();
    const first = await startServer(config, { log: silentLogger, seed: seedV1 });
    let firstOpen = true;
    cleanups.push(() => (firstOpen ? first.close() : undefined));

    const setupRes = await fetch(`${first.url}/api/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        method: 'local',
        username: 'admin',
        password: 'a long enough password',
        collectionName: 'Trains',
        baseCurrency: 'USD',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { collection } = await body(setupRes);
    const cookie =
      setupRes.headers
        .getSetCookie()
        .map((line) => line.split(';')[0] ?? '')
        .find((pair) => pair.startsWith('railtally_session=') && pair.length > 'railtally_session='.length) ?? '';
    const list = async (url: string) =>
      (await body(fetch(`${url}/api/collections/${collection.id}/reference/manufacturer`, { headers: { cookie } })))
        .items as { name: string; aliases: string[] }[];

    expect((await list(first.url)).map((m) => m.name)).toEqual(['Atlas', 'Kato']);
    await first.close();
    firstOpen = false;

    const second = await startServer(config, { log: silentLogger, seed: seedV2 });
    cleanups.push(() => second.close());
    const kato = (await list(second.url)).find((m) => m.name === 'Kato');
    expect(kato?.aliases).toEqual(['Kato USA', 'Sekisui']);
  });
});
