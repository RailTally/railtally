import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Db, openDatabase, runMigrations } from '@railtally/db';
import { type AppDeps, createApp, DEFAULT_AUTH } from '../src/app.ts';
import { FailureLimiter } from '../src/auth/limiter.ts';
import type { SetupState } from '../src/auth/routes.ts';
import type { AuthConfig, Config } from '../src/config.ts';
import { silentLogger } from '../src/logger.ts';

export const cleanups: (() => Promise<void> | void)[] = [];

export async function runCleanups() {
  for (const fn of cleanups.splice(0).reverse()) await fn();
}

export function tempConfig(overrides: Partial<Config> = {}): Config {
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
    setupWindowMinutes: 30,
    desktop: false,
    // No web app in server tests, whether or not apps/web has been built locally.
    webDir: join(dataDir, 'no-web-app'),
    maxUploadBytes: 30 * 1024 * 1024,
    auth: DEFAULT_AUTH,
    demo: null,
    catalogUrl: 'http://catalog.invalid',
    ...overrides,
  };
}

export function migratedDb(): Db {
  const db = openDatabase(':memory:');
  runMigrations(db, { backupDir: null });
  cleanups.push(() => {
    db.$client.close();
  });
  return db;
}

export const SETUP_TOKEN = 'test-setup-token';

/**
 * An app wired to a fresh in-memory database. The peer IP comes from an
 * `x-test-peer` header so tests can play both the proxy and a stranger.
 */
export function testApp(auth: Partial<AuthConfig> = {}, extra: Partial<AppDeps> = {}) {
  const db = migratedDb();
  // Window closed by default, so tests exercise the token path unless they open it.
  const setup: SetupState = { token: SETUP_TOKEN, windowEndsAt: null };
  const app = createApp({
    version: '0.0.0-test',
    health: () => ({ status: 'ready', migrationsApplied: 0 }),
    getDb: () => db,
    auth: { ...DEFAULT_AUTH, ...auth },
    setup,
    log: silentLogger,
    remoteAddress: (c) => c.req.header('x-test-peer') ?? '203.0.113.9',
    limiter: new FailureLimiter(),
    ...extra,
  });
  return { app, db, setup };
}

/** Pulls `name=value` pairs out of Set-Cookie headers (ignores cleared cookies). */
export function cookiesFrom(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of res.headers.getSetCookie()) {
    const [pair = ''] = line.split(';');
    const eq = pair.indexOf('=');
    const value = pair.slice(eq + 1);
    if (value !== '' && !/max-age=0/i.test(line)) out[pair.slice(0, eq)] = value;
  }
  return out;
}

export const cookieHeader = (cookies: Record<string, string>) =>
  Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

/** Response body as loosely-typed JSON, for reading fields in assertions. */
// biome-ignore lint/suspicious/noExplicitAny: test assertions read arbitrary response shapes
export const body = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

export const json = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

/**
 * A test app with an owner already set up and signed in. `send` makes a JSON request
 * under /api/collections/<the owner's collection> as that owner (like a browser would).
 */
export async function ownerApp(extra: Partial<AppDeps> = {}) {
  const t = testApp({}, extra);
  const res = await t.app.request(
    '/api/setup',
    json({
      setupToken: SETUP_TOKEN,
      method: 'local',
      username: 'ada',
      password: 'a long enough password',
      collectionName: 'Trains',
      baseCurrency: 'USD',
    }),
  );
  const created = await body(res);
  const cookie = cookieHeader(cookiesFrom(res));
  const collectionId = created.collection.id as string;
  const send = (method: string, path: string, payload?: unknown, headers: Record<string, string> = { cookie }) =>
    t.app.request(`/api/collections/${collectionId}${path}`, {
      method,
      headers: {
        origin: 'http://localhost:8080',
        ...headers,
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  return { ...t, cookie, collectionId, userId: created.user.id as string, send };
}
