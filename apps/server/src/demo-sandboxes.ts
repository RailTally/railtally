// Demo install sandboxes (railtally.app, decided 2026-11-29). With RAILTALLY_DEMO on, "Try the
// demo" (POST /demo/start) gives each visitor a private sandbox: a temporary user with no
// sign-in method, one collection filled with the demo data, and a browser session. Nobody else
// can see what a visitor types or deletes. Sandboxes are deleted after RAILTALLY_DEMO_IDLE_MINUTES
// without use (judged by the session's last_seen_at, which moves at most hourly) or
// RAILTALLY_DEMO_MAX_HOURS after they were made, whichever comes first.
//
// Limits: at most RAILTALLY_DEMO_MAX_SANDBOXES at once, RAILTALLY_DEMO_PER_HOUR new ones per
// visitor address, and the guard below: a demo visitor can use their own collection but not
// API tokens, MCP, invites, people, moving items out, new collections, account settings or any
// admin screen.

import { createCollection, deleteCollectionData, type SeedSet } from '@railtally/core';
import type { Db } from '@railtally/db';
import { attachments, demoSandboxes, sessions, userIdentities, userPreferences, users } from '@railtally/db/schema';
import { and, count, eq, max } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import type { AuthUser } from './auth/accounts.ts';
import type { DemoConfig } from './config.ts';
import { loadDemoCollection } from './demo.ts';
import type { FileStore } from './files/store.ts';
import type { Logger } from './logger.ts';
import { say } from './say.ts';
import { seedCollection } from './seed.ts';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** Most photos and files a visitor can add to their sandbox. */
// Counts the demo's own 10 photos, so visitors can add 20 of their own.
export const DEMO_MAX_FILES = 30;

export interface DemoInfo {
  /** When the sandbox is deleted at the latest (it goes sooner when left idle). */
  expiresAt: number;
  idleMinutes: number;
}

export type StartResult = { user: AuthUser; collectionId: string } | { error: 'busy' | 'too_many' };

/** Counts recent starts per visitor address, in memory (a restart forgets, which is fine). */
class HourlyCounter {
  private hits = new Map<string, number[]>();
  private readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  allow(key: string, now: number): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < HOUR);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.delete(key); // re-insert: the Map's order is oldest activity first
    this.hits.set(key, recent);
    // Never grows without bound, and never forgets everyone at once (L2 review E5).
    if (this.hits.size > 10_000) {
      for (const [k, t] of this.hits) if (t.every((x) => now - x >= HOUR)) this.hits.delete(k);
      for (const k of this.hits.keys()) {
        if (this.hits.size <= 10_000) break;
        this.hits.delete(k);
      }
    }
    return true;
  }
}

export interface Demo {
  config: DemoConfig;
  start(db: Db, previousUserId: string | null, clientKey: string): Promise<StartResult>;
  info(db: Db, userId: string): DemoInfo | null;
  /** Deletes expired and idle sandboxes; returns how many. */
  sweep(db: Db, now?: number): Promise<number>;
  /** Limits what a demo visitor can do. Runs after auth.identify. */
  guard: (getDb: () => Db | null) => MiddlewareHandler;
}

export function createDemo(opts: {
  config: DemoConfig;
  files: FileStore | null;
  seed: SeedSet | null;
  log: Logger;
  photoDir?: string;
}): Demo {
  const { config, log } = opts;
  const counter = new HourlyCounter(config.perHour);

  const sandboxOf = (db: Db, userId: string) =>
    db.select().from(demoSandboxes).where(eq(demoSandboxes.userId, userId)).get() ?? null;

  /** Removes a sandbox: its collection with everything in it, then the visitor account. */
  const remove = async (db: Db, sandbox: { userId: string; collectionId: string }) => {
    const { filesToRemove } = deleteCollectionData(db, sandbox.collectionId);
    db.transaction((tx) => {
      tx.delete(sessions).where(eq(sessions.userId, sandbox.userId)).run();
      tx.delete(userIdentities).where(eq(userIdentities.userId, sandbox.userId)).run();
      tx.delete(userPreferences).where(eq(userPreferences.userId, sandbox.userId)).run();
      tx.delete(users).where(eq(users.id, sandbox.userId)).run();
    });
    for (const sha of filesToRemove) await opts.files?.remove(sha).catch(() => undefined);
  };

  const lastSeen = (db: Db, userId: string): number | null =>
    db
      .select({ at: max(sessions.lastSeenAt) })
      .from(sessions)
      .where(eq(sessions.userId, userId))
      .get()?.at ?? null;

  return {
    config,

    async start(db, previousUserId, clientKey) {
      const now = Date.now();
      // "Start over": the visitor's old sandbox goes first, and doesn't count against them.
      const previous = previousUserId ? sandboxOf(db, previousUserId) : null;
      if (previous) await remove(db, previous);
      else if (!counter.allow(clientKey, now)) return { error: 'too_many' };
      const open = db.select({ n: count() }).from(demoSandboxes).get()?.n ?? 0;
      if (open >= config.maxSandboxes) return { error: 'busy' };

      const user = db
        .insert(users)
        .values({ displayName: say('server.demo.visitorName').message })
        .returning()
        .get();
      const { id: collectionId } = createCollection(db, user.id, {
        name: say('server.demo.collectionName').message,
        baseCurrency: 'USD',
      });
      db.insert(demoSandboxes)
        .values({ userId: user.id, collectionId, expiresAt: now + config.maxHours * HOUR })
        .run();
      try {
        if (opts.seed) seedCollection(db, collectionId, opts.seed, log);
        if (opts.files) {
          await loadDemoCollection(
            db,
            opts.files,
            { collectionId, actor: { kind: 'user', userId: user.id } },
            {
              photoDir: opts.photoDir,
            },
          );
        }
      } catch (err) {
        await remove(db, { userId: user.id, collectionId });
        throw err;
      }
      return {
        user: {
          id: user.id,
          displayName: user.displayName,
          email: null,
          isInstanceAdmin: false,
          mustChangePassword: false,
        },
        collectionId,
      };
    },

    info(db, userId) {
      const sandbox = sandboxOf(db, userId);
      if (!sandbox) return null;
      // The hard limit; idle sandboxes go sooner (the banner says both).
      return { expiresAt: sandbox.expiresAt, idleMinutes: config.idleMinutes };
    },

    async sweep(db, now = Date.now()) {
      const all = db.select().from(demoSandboxes).all();
      let removed = 0;
      for (const s of all) {
        const seen = lastSeen(db, s.userId) ?? s.createdAt;
        if (s.expiresAt <= now || seen + config.idleMinutes * MINUTE <= now) {
          try {
            await remove(db, s);
            removed++;
          } catch (err) {
            log.error(`Removing demo sandbox ${s.id} failed`, err);
          }
        }
      }
      if (removed) log.info(`Demo: removed ${removed} expired sandbox(es)`);
      return removed;
    },

    guard: (getDb) => async (c, next) => {
      const user = (c as Context<{ Variables: { user: AuthUser | null } }>).get('user');
      const db = getDb();
      if (!user || !db) return next();
      const sandbox = sandboxOf(db, user.id);
      if (!sandbox) return next();
      const verdict = allowed(c.req.method, c.req.path, sandbox.collectionId);
      if (verdict === 'files' && countFiles(db, sandbox.collectionId) >= DEMO_MAX_FILES) {
        return c.json({ error: 'demo_limit', ...say('server.demo.tooManyFiles', { count: DEMO_MAX_FILES }) }, 403);
      }
      if (verdict === false) return c.json({ error: 'demo_limit', ...say('server.demo.notInDemo') }, 403);
      return next();
    },
  };
}

function countFiles(db: Db, collectionId: string): number {
  return (
    db
      .select({ n: count() })
      .from(attachments)
      .where(and(eq(attachments.collectionId, collectionId)))
      .get()?.n ?? 0
  );
}

/** POST routes (after /api/collections/<id>/) that save an uploaded file as an attachment. */
const DEMO_UPLOAD_ROUTES = new Set([
  'attachments',
  'imports/files',
  'jmri/roster/files',
  'jmri/roster/export/files',
  'jmri/ops/files',
  'jmri/ops/export/files',
]);

/**
 * What a demo visitor may do: read anything they can see (except admin and token screens), and
 * change only their own collection, minus inviting people, moving items out and the like.
 * Returns 'files' for an upload (checked against DEMO_MAX_FILES).
 */
export function allowed(method: string, path: string, collectionId: string): boolean | 'files' {
  if (path === '/mcp' || path.startsWith('/mcp/')) return false;
  if (!path.startsWith('/api/')) return true; // the web app, /healthz, /demo/start, /auth/logout
  const denied = ['/api/admin', '/api/tokens', '/api/accounts', '/api/me/sign-in-methods', '/api/me/password'];
  if (denied.some((p) => path === p || path.startsWith(`${p}/`))) return false;
  if (method === 'GET' || method === 'HEAD') return true;
  if (path === '/api/auth/logout' || path === '/api/me/preferences') return true;
  const own = `/api/collections/${collectionId}/`;
  if (!path.startsWith(own)) return false;
  const rest = path.slice(own.length);
  if (/^(invites|people)(\/|$)/.test(rest)) return false;
  // Moving items out, and items files (they carry photos straight into storage).
  if (/^items\/transfer(-check|-export|-import)?(\/|$)/.test(rest)) return false;
  // Every route that stores an uploaded file counts against DEMO_MAX_FILES.
  if (method === 'POST' && DEMO_UPLOAD_ROUTES.has(rest)) return 'files';
  return true;
}

/** The sweep's interval. */
export const DEMO_SWEEP_INTERVAL = 5 * MINUTE;
