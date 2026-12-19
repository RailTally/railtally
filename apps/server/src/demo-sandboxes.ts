// Demo install sandboxes (railtally.app, decided 2026-11-29). With RAILTALLY_DEMO on, "Try the
// demo" (POST /demo/start) gives each visitor a private sandbox: a temporary user with no
// sign-in method, one collection filled with the demo data, and a browser session. Nobody else
// can see what a visitor types or deletes. Sandboxes are deleted after RAILTALLY_DEMO_IDLE_MINUTES
// without use (judged by the session's last_seen_at, which on a demo install moves on every request) or
// RAILTALLY_DEMO_MAX_HOURS after a visitor was given them, whichever comes first.
//
// Pool (the maintainer's ask 2026-12-03): filling a sandbox takes a few seconds, so the server keeps
// RAILTALLY_DEMO_POOL of them filled and waiting (claimed_at null, no session). "Try the demo"
// claims the oldest one, which starts its clock, and a replacement is made a little later, once
// the visitor's first page has loaded (filling blocks the server while it runs). With the pool
// empty, a sandbox is made on the spot as before.
//
// Limits: at most RAILTALLY_DEMO_MAX_SANDBOXES at once, RAILTALLY_DEMO_PER_HOUR new ones per
// visitor address, and the guard below: a demo visitor can use their own collection but not
// API tokens, MCP, invites, people, moving items out, new collections, account settings or any
// admin screen.

import { createCollection, deleteCollectionData, fileInUse, type SeedSet } from '@railtally/core';
import type { Db } from '@railtally/db';
import { attachments, demoSandboxes, sessions, userIdentities, userPreferences, users } from '@railtally/db/schema';
import { and, asc, count, eq, isNull, max } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import type { AuthUser } from './auth/accounts.ts';
import type { DemoConfig } from './config.ts';
import { loadDemoCollection } from './demo.ts';
import { countDemoVisit, type PlaceLookup } from './demo-visits.ts';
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
export class HourlyCounter {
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
  /**
   * Forgets every address with no visit in the last hour, as the privacy page promises; the
   * sweep calls it, so an address that never comes back isn't kept (Antigravity review R8).
   */
  prune(now: number): void {
    for (const [k, t] of this.hits) if (t.every((x) => now - x >= HOUR)) this.hits.delete(k);
  }
  /** How many addresses are remembered (for tests). */
  get size(): number {
    return this.hits.size;
  }
}

export interface Demo {
  config: DemoConfig;
  start(db: Db, previousUserId: string | null, clientKey: string): Promise<StartResult>;
  info(db: Db, userId: string): DemoInfo | null;
  /** Deletes expired and idle sandboxes, then tops up the pool; returns how many were deleted. */
  sweep(db: Db, now?: number): Promise<number>;
  /** Fills the pool up to RAILTALLY_DEMO_POOL ready sandboxes (one run at a time). */
  refill(db: Db): Promise<void>;
  /** Stops a waiting refill (server shutdown). */
  stop(): void;
  /** Waits for visit counts still being looked up (before the database closes). */
  drain(): Promise<void>;
  /** Limits what a demo visitor can do. Runs after auth.identify. */
  guard: (getDb: () => Db | null) => MiddlewareHandler;
}

export function createDemo(opts: {
  config: DemoConfig;
  files: FileStore | null;
  seed: SeedSet | null;
  log: Logger;
  photoDir?: string;
  /** How long after a claim the replacement is made (default 15 s; tests use 0). */
  refillDelayMs?: number;
  /** Where a visitor is, for the visit counts (docs §2 demo_visits); none = counted as unknown. */
  place?: PlaceLookup;
  /** Longest wait for a place before counting the visit as unknown (default 10 s). */
  placeTimeoutMs?: number;
}): Demo {
  const { config, log } = opts;
  const counter = new HourlyCounter(config.perHour);
  const refillDelay = opts.refillDelayMs ?? 15_000;
  let refilling: Promise<void> | null = null;
  /** The pool sandbox being filled right now, if any. */
  let filling: Promise<void> | null = null;
  let refillTimer: NodeJS.Timeout | null = null;
  let stopped = false;
  const placeTimeout = opts.placeTimeoutMs ?? 10_000;
  /** Visit counts waiting for their place; shutdown waits for them (Codex review of ef38940). */
  const counting = new Set<Promise<void>>();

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
    for (const sha of filesToRemove) {
      await opts.files?.removeUnused(sha, () => fileInUse(db, sha)).catch(() => false);
    }
  };

  const lastSeen = (db: Db, userId: string): number | null =>
    db
      .select({ at: max(sessions.lastSeenAt) })
      .from(sessions)
      .where(eq(sessions.userId, userId))
      .get()?.at ?? null;

  /** Uploads being saved right now, per sandbox collection (checked with the files already saved). */
  const uploading = new Map<string, number>();
  // Sandboxes being filled have no row yet; they count against the cap too, so visitors starting
  // at the same moment can't go over it (Codex review #40).
  let making = 0;
  const openCount = (db: Db) => (db.select({ n: count() }).from(demoSandboxes).get()?.n ?? 0) + making;
  const readyCount = (db: Db) =>
    db.select({ n: count() }).from(demoSandboxes).where(isNull(demoSandboxes.claimedAt)).get()?.n ?? 0;

  /** Makes and fills a sandbox: claimed now when `claimed`, otherwise left ready in the pool. */
  const make = async (db: Db, claimed: boolean) => {
    making++;
    try {
      return await fill(db, claimed);
    } finally {
      making--;
    }
  };
  const fill = async (db: Db, claimed: boolean) => {
    const now = Date.now();
    const user = db
      .insert(users)
      .values({ displayName: say('server.demo.visitorName').message })
      .returning()
      .get();
    const { id: collectionId } = createCollection(db, user.id, {
      name: say('server.demo.collectionName').message,
      baseCurrency: 'USD',
    });
    try {
      if (opts.seed) seedCollection(db, collectionId, opts.seed, log);
      if (opts.files) {
        await loadDemoCollection(
          db,
          opts.files,
          { collectionId, actor: { kind: 'user', userId: user.id } },
          { photoDir: opts.photoDir },
        );
      }
    } catch (err) {
      await remove(db, { userId: user.id, collectionId });
      throw err;
    }
    // The row is written only once the sandbox is full: filling waits on the photos part way,
    // and a visitor must never be handed a half-filled one. A pool sandbox nobody takes within
    // the hard limit is replaced by a fresh one (sweep).
    const at = claimed ? Date.now() : null;
    db.insert(demoSandboxes)
      .values({ userId: user.id, collectionId, expiresAt: (at ?? now) + config.maxHours * HOUR, claimedAt: at })
      .run();
    return { userId: user.id, displayName: user.displayName, collectionId };
  };

  /** Takes the oldest ready sandbox and starts its clock; null when the pool is empty. */
  const claim = (db: Db) =>
    db.transaction((tx) => {
      const ready = tx
        .select()
        .from(demoSandboxes)
        .where(isNull(demoSandboxes.claimedAt))
        .orderBy(asc(demoSandboxes.createdAt), asc(demoSandboxes.id))
        .limit(1)
        .get();
      if (!ready) return null;
      const now = Date.now();
      tx.update(demoSandboxes)
        .set({ claimedAt: now, expiresAt: now + config.maxHours * HOUR })
        .where(eq(demoSandboxes.id, ready.id))
        .run();
      const user = tx.select().from(users).where(eq(users.id, ready.userId)).get();
      return { userId: ready.userId, displayName: user?.displayName ?? '', collectionId: ready.collectionId };
    });

  const refill = (db: Db): Promise<void> => {
    if (refilling) return refilling;
    const run = async () => {
      try {
        while (!stopped && readyCount(db) < config.pool && openCount(db) < config.maxSandboxes) {
          filling = make(db, false).then(() => undefined);
          try {
            await filling;
          } finally {
            filling = null;
          }
          // Let waiting requests through between sandboxes.
          await new Promise((r) => setImmediate(r));
        }
      } catch (err) {
        if (!stopped) log.error('Demo: preparing a sandbox for the pool failed', err);
      }
    };
    // .finally always runs later, so a run with nothing to do can't clear the marker before
    // it's set (and leave it set for good).
    refilling = run().finally(() => {
      refilling = null;
    });
    return refilling;
  };

  /** Tops up the pool a little later, after the visitor's first page has loaded. */
  const scheduleRefill = (db: Db) => {
    if (stopped || config.pool === 0 || refillTimer) return;
    refillTimer = setTimeout(() => {
      refillTimer = null;
      void refill(db);
    }, refillDelay);
    refillTimer.unref();
  };

  return {
    config,

    async start(db, previousUserId, clientKey) {
      // "Start over": the visitor's old sandbox goes first, and doesn't count against them.
      const previous = previousUserId ? sandboxOf(db, previousUserId) : null;
      if (previous) await remove(db, previous);
      else if (!counter.allow(clientKey, Date.now())) return { error: 'too_many' };

      let sandbox = claim(db);
      // One is being filled for the pool: waiting for it beats making a second one alongside
      // (both would run at half speed).
      if (!sandbox && filling) {
        await filling.catch(() => undefined);
        sandbox = claim(db);
      }
      if (!sandbox) {
        if (openCount(db) >= config.maxSandboxes) return { error: 'busy' };
        sandbox = await make(db, true);
      }
      scheduleRefill(db);
      // Counted once per visit ("Start over" isn't a new one), after the answer: the lookup may
      // read a large file. The address goes no further than the lookup.
      if (!previous) {
        let timer: NodeJS.Timeout | undefined;
        const lookup = Promise.race([
          (opts.place ?? (async () => null))(clientKey).catch(() => null),
          new Promise<null>((resolve) => {
            timer = setTimeout(resolve, placeTimeout, null);
          }),
        ]);
        const saved = lookup.then((place) => {
          clearTimeout(timer);
          try {
            countDemoVisit(db, place);
          } catch (err) {
            log.error('Demo visits: count not saved', err);
          }
        });
        counting.add(saved);
        void saved.then(() => counting.delete(saved));
      }
      return {
        user: {
          id: sandbox.userId,
          displayName: sandbox.displayName,
          email: null,
          isInstanceAdmin: false,
          mustChangePassword: false,
        },
        collectionId: sandbox.collectionId,
      };
    },

    refill,

    stop() {
      stopped = true;
      if (refillTimer) clearTimeout(refillTimer);
      refillTimer = null;
    },

    async drain() {
      await Promise.all(counting);
    },

    info(db, userId) {
      const sandbox = sandboxOf(db, userId);
      if (!sandbox) return null;
      // The hard limit; idle sandboxes go sooner (the banner says both).
      return { expiresAt: sandbox.expiresAt, idleMinutes: config.idleMinutes };
    },

    async sweep(db, now = Date.now()) {
      counter.prune(now);
      const all = db.select().from(demoSandboxes).all();
      let removed = 0;
      for (const s of all) {
        // A ready pool sandbox has nobody to be idle; it only goes at its hard limit.
        const idle =
          s.claimedAt !== null && (lastSeen(db, s.userId) ?? s.claimedAt) + config.idleMinutes * MINUTE <= now;
        if (s.expiresAt <= now || idle) {
          try {
            await remove(db, s);
            removed++;
          } catch (err) {
            log.error(`Removing demo sandbox ${s.id} failed`, err);
          }
        }
      }
      if (removed) log.info(`Demo: removed ${removed} expired sandbox(es)`);
      if (config.pool > 0) void refill(db);
      return removed;
    },

    guard: (getDb) => async (c, next) => {
      const user = (c as Context<{ Variables: { user: AuthUser | null } }>).get('user');
      const db = getDb();
      if (!user || !db) return next();
      const sandbox = sandboxOf(db, user.id);
      if (!sandbox) return next();
      const verdict = allowed(c.req.method, c.req.path, sandbox.collectionId);
      if (verdict === false) return c.json({ error: 'demo_limit', ...say('server.demo.notInDemo') }, 403);
      if (verdict !== 'files') return next();
      // Uploads still being saved count too: several sent at once would otherwise all pass
      // before any of them was saved (Codex adversarial review 2026-12-09, batch 9).
      const id = sandbox.collectionId;
      const busy = uploading.get(id) ?? 0;
      if (countFiles(db, id) + busy >= DEMO_MAX_FILES) {
        return c.json({ error: 'demo_limit', ...say('server.demo.tooManyFiles', { count: DEMO_MAX_FILES }) }, 403);
      }
      uploading.set(id, busy + 1);
      try {
        return await next();
      } finally {
        const left = (uploading.get(id) ?? 1) - 1;
        if (left > 0) uploading.set(id, left);
        else uploading.delete(id);
      }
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
  // The community catalog is a real public service: a visitor's search never reaches it, even
  // where lookups are on (reads are otherwise free, so this comes first).
  if (
    /^\/api\/collections\/[^/]+\/(catalog\/search|catalog\/barcode-guess|catalog\/name-check|series-catalog)$/.test(
      path,
    )
  )
    return false;
  if (method === 'GET' || method === 'HEAD') return true;
  if (path === '/api/auth/logout' || path === '/api/me/preferences') return true;
  // First-run setup checks its own token; an operator who tried the demo first may still have a
  // visitor's cookie (Codex adversarial review of 1fff24c).
  if (path === '/api/setup') return true;
  const own = `/api/collections/${collectionId}/`;
  if (!path.startsWith(own)) return false;
  const rest = path.slice(own.length);
  if (/^(invites|people)(\/|$)/.test(rest)) return false;
  // Moving items out, and items files (they carry photos straight into storage).
  if (/^items\/transfer(-check|-export|-import)?(\/|$)/.test(rest)) return false;
  // The community catalog is a real public service: a demo visitor never sends, links or asks.
  if (/^products\/[^/]+\/catalog\/(send|check|link|correct|photos\/send|photos\/check)$/.test(rest)) return false;
  if (/^catalog\/products\/(check|send)$/.test(rest)) return false;
  // Series too: sending, checking, linking, updates, corrections and copying all reach the catalog.
  if (/^series\/[^/]+\/catalog\/(send|check|link|updates|corrections)$/.test(rest)) return false;
  if (/^series-catalog\/[^/]+\/copy$/.test(rest)) return false;
  // Every route that stores an uploaded file counts against DEMO_MAX_FILES.
  if (method === 'POST' && DEMO_UPLOAD_ROUTES.has(rest)) return 'files';
  return true;
}

/** The sweep's interval. */
export const DEMO_SWEEP_INTERVAL = 5 * MINUTE;
