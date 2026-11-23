import { mkdirSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { type Db, openDatabase, runMigrations } from '@railtally/db';
import { createApp, type Health } from './app.ts';
import type { Config } from './config.ts';
import { assertSafeDatabaseLocation } from './db-location.ts';

export const VERSION: string = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
).version;

export interface Logger {
  info(msg: string): void;
  error(msg: string, err?: unknown): void;
}
export const consoleLogger: Logger = {
  info: (msg) => console.log(msg),
  error: (msg, err) => console.error(msg, err ?? ''),
};

export interface RunningServer {
  url: string;
  health(): Health;
  /** The open database, once startup succeeded. */
  db(): Db | null;
  close(): Promise<void>;
}

/**
 * Starts RailTally:
 *  1. refuses unsafe database locations (throws ConfigError before listening)
 *  2. starts listening, with /healthz answering 503 "starting"
 *  3. opens the database and runs migrations (backing up first)
 *  4. flips /healthz to 200 "ready" — or to 503 "failed" if startup failed,
 *     so a health-gated auto-update rolls back instead of serving a broken app.
 */
export async function startServer(config: Config, log: Logger = consoleLogger): Promise<RunningServer> {
  if (!config.allowUnsafeDbLocation) assertSafeDatabaseLocation(config.dataDir);
  mkdirSync(config.dataDir, { recursive: true });

  let health: Health = { status: 'starting' };
  let db: Db | null = null;

  const app = createApp({ version: VERSION, health: () => health });
  const server = await new Promise<Server>((resolveListening, reject) => {
    const s = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () =>
      resolveListening(s as Server),
    );
    s.once('error', reject);
  });
  const { port } = server.address() as AddressInfo;
  const url = `http://${config.host.includes(':') ? `[${config.host}]` : config.host}:${port}`;

  try {
    db = openDatabase(config.dbPath);
    const result = runMigrations(db, { backupDir: config.backupDir });
    if (result.backupPath) log.info(`Backed up database before migrating: ${result.backupPath}`);
    if (result.applied > 0) log.info(`Applied ${result.applied} migration(s)`);
    health = { status: 'ready', migrationsApplied: result.applied };
  } catch (err) {
    health = { status: 'failed', reason: 'startup_failed' };
    log.error('Startup failed; /healthz will report 503 until this is fixed.', err);
  }

  return {
    url,
    health: () => health,
    db: () => db,
    close: () =>
      new Promise<void>((resolveClosed) => {
        server.close(() => {
          db?.$client.close();
          resolveClosed();
        });
        server.closeAllConnections();
      }),
  };
}
