import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type Health } from '../src/app.ts';
import type { Config } from '../src/config.ts';
import { type Logger, type RunningServer, startServer, VERSION } from '../src/server.ts';

const silent: Logger = { info: () => {}, error: () => {} };
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempConfig(overrides: Partial<Config> = {}): Config {
  const dataDir = mkdtempSync(join(tmpdir(), 'railtally-server-'));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  return {
    dataDir,
    dbPath: join(dataDir, 'railtally.sqlite'),
    attachmentsDir: join(dataDir, 'attachments'),
    backupDir: join(dataDir, 'backups'),
    host: '127.0.0.1',
    port: 0, // any free port
    allowUnsafeDbLocation: false,
    ...overrides,
  };
}

async function start(config: Config): Promise<RunningServer> {
  const server = await startServer(config, silent);
  cleanups.push(() => server.close());
  return server;
}

describe('/healthz', () => {
  const app = (h: Health) => createApp({ version: '9.9.9', health: () => h });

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

  it('starts again on an up-to-date database without migrating or backing up', async () => {
    const config = tempConfig();
    const first = await startServer(config, silent);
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
  });

  it('refuses an unsafe data folder before listening', async () => {
    const config = tempConfig();
    const cloudDir = join(config.dataDir, 'Dropbox', 'railtally');
    await expect(
      startServer({ ...config, dataDir: cloudDir, dbPath: join(cloudDir, 'x.sqlite') }, silent),
    ).rejects.toThrow(/cloud-sync folder/);
  });
});
