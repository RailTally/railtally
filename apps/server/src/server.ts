import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { applyOrderSplitRules, type SeedSet } from '@railtally/core';
import { type Db, openDatabase, runMigrations } from '@railtally/db';
import { createApp, type Health } from './app.ts';
import { ArchiveError } from './archive.ts';
import {
  type ArchiveService,
  createArchiveService,
  finishInterruptedReset,
  PutBackFailed,
  ReopenFailed,
  recoverInterruptedRestore,
} from './archive-service.ts';
import { purgeExpiredSessions, setupNeeded } from './auth/accounts.ts';
import { createOidcProvider, type OidcProvider, oidcPaths } from './auth/oidc.ts';
import type { SetupState } from './auth/routes.ts';
import { randomToken } from './auth/tokens.ts';
import type { Config } from './config.ts';
import { assertSafeDatabaseLocation, keepDataFolderPrivate } from './db-location.ts';
import { createDemo, DEMO_SWEEP_INTERVAL } from './demo-sandboxes.ts';
import { placeFromFile } from './demo-visits.ts';
import { FileStore } from './files/store.ts';
import { removeStoredJmriCvs } from './jmri-cleanup.ts';
import { consoleLogger, type Logger } from './logger.ts';
import { createNetworkServe, nodeListen } from './network.ts';
import { loadOrCreateAuthority } from './network-cert.ts';
import { loadSeedSet, seedAllCollections, seedCollection } from './seed.ts';
import { systemTailscale } from './tailscale.ts';
import { createUpdateCheck } from './update-check.ts';
import { DEFAULT_WEB_DIR } from './web.ts';

export type { Logger } from './logger.ts';
export { consoleLogger } from './logger.ts';

export const VERSION: string = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
).version;

export interface RunningServer {
  url: string;
  health(): Health;
  /** The open database, once startup succeeded. */
  db(): Db | null;
  /** The first-run setup token, while no user exists. */
  setupToken(): string | null;
  close(): Promise<void>;
}

export interface StartOptions {
  log?: Logger;
  /** Tests only: substitute the identity provider. */
  oidc?: OidcProvider[];
  /** Seed data to load; defaults to the bundled seed-data folder. null = no seeding. */
  seed?: SeedSet | null;
  /** Tests only: a smaller limit for an uploaded archive than the real 20 GB. */
  maxRestoreBytes?: number;
}

const SESSION_PURGE_INTERVAL = 6 * 60 * 60 * 1000;
/** How often the archive schedule is checked. */
const ARCHIVE_CHECK_INTERVAL = 5 * 60 * 1000;

/**
 * Whether the archive schedule runs. Not on a demo: archives would keep visitors' uploads after
 * their sandbox is deleted, against what the demo promises (pre-beta review, 2026-12-10).
 */
export const archivesScheduled = (config: Pick<Config, 'demo'>): boolean => !config.demo;
/** The update check looks hourly whether its daily question to GitHub is due. */
const UPDATE_CHECK_INTERVAL = 60 * 60 * 1000;

/**
 * Starts RailTally:
 *  1. refuses unsafe database locations (throws ConfigError before listening)
 *  2. starts listening, with /healthz answering 503 "starting"
 *  3. opens the database and runs migrations (backing up first)
 *  4. flips /healthz to 200 "ready" — or to 503 "failed" if startup failed,
 *     so a health-gated auto-update rolls back instead of serving a broken app
 *  5. if no user exists yet, prints a first-run setup token (and opens a setup window if configured)
 */
export async function startServer(config: Config, options: StartOptions = {}): Promise<RunningServer> {
  // A demo keeps its pre-migration copies in its own data folder, never a shared backup folder:
  // migrating prunes old copies there, and its start-up clean-up deletes them (Antigravity
  // review of the demo retention change).
  const backupDir = config.demo ? join(config.dataDir, 'backups') : config.backupDir;
  const log = options.log ?? consoleLogger;
  if (!config.allowUnsafeDbLocation) assertSafeDatabaseLocation(config.dataDir);
  mkdirSync(config.dataDir, { recursive: true });
  const openFolder = keepDataFolderPrivate(config.dataDir);
  if (openFolder) log.error(openFolder);

  let health: Health = { status: 'starting' };
  let db: Db | null = null;
  /** The JMRI CV clean-up failed and hasn't worked since: no archives meanwhile (rule 9). */
  let cvsPending = false;
  const setup: SetupState = {
    token: null,
    windowEndsAt: null,
    windowMinutes: config.demo ? 0 : config.setupWindowMinutes,
    desktopKey: config.desktop?.setupKey ?? null,
  };
  const oidc =
    options.oidc !== undefined
      ? options.oidc
      : config.auth.oidc.map((p) => createOidcProvider(p, `${config.auth.publicUrl}${oidcPaths(p.id).callback}`));

  const seed = options.seed !== undefined ? options.seed : loadSeedSet();

  /** Opens the database, migrates, seeds. Used at startup and after a restore. */
  const openAndPrepare = () => {
    const opened = openDatabase(config.dbPath);
    let result: ReturnType<typeof runMigrations>;
    try {
      result = runMigrations(opened, { backupDir });
      if (result.backupPath && config.demo) {
        // A demo's sandboxes are temporary and promised to be deleted: a copy of the database
        // must not outlive them. Kept only until the migration has worked (pre-beta review).
        rmSync(result.backupPath, { force: true });
        log.info('Demo: removed the pre-migration copy of the database (sandboxes are temporary).');
      } else if (result.backupPath) log.info(`Backed up database before migrating: ${result.backupPath}`);
      if (result.applied > 0) log.info(`Applied ${result.applied} migration(s)`);
      purgeExpiredSessions(opened);
      // Once per install, after the backup above: orders re-split under the current rules
      // (shipping evenly, tax/fees/discount by price; data-model §13 2026-12-18).
      const resplit = applyOrderSplitRules(opened);
      if (resplit) log.info(`Re-split shipping and tax on ${resplit} order(s) under the new rules`);
    } catch (err) {
      // Let go of the file, or a restore can't put the previous database back (Windows locks
      // open files; Codex and Antigravity reviews of the restore change).
      opened.$client.close();
      throw err;
    }
    if (seed) {
      try {
        seedAllCollections(opened, seed, log);
      } catch (err) {
        log.error('Applying seed data failed; continuing without it', err);
      }
    }
    return { opened, applied: result.applied };
  };

  /** With no users: a setup token, and (if configured) a window when setup needs none. */
  const openSetupWindow = () => {
    setup.token = randomToken();
    // A demo install is public from the first minute: setup always needs the token from the log.
    const minutes = config.demo ? 0 : config.setupWindowMinutes;
    if (config.desktop) {
      // No timed window: the app's own window needs no token; anywhere else uses this one.
      log.info('No users yet: the desktop app shows the first-run setup.');
    } else if (minutes > 0) {
      setup.windowEndsAt = Date.now() + minutes * 60 * 1000;
      log.info(
        `No users yet. Open ${config.auth.publicUrl}/setup within ${minutes} minutes to create the administrator ` +
          '(restart RailTally to reopen the window).',
      );
    }
    if (minutes > 0 || config.desktop || config.demo) {
      log.info(`Fallback first-run setup token (valid until restart): ${setup.token}`);
    } else {
      log.info(
        `No users yet. Open ${config.auth.publicUrl}/setup and enter this first-run setup token ` +
          `(valid until restart): ${setup.token}`,
      );
    }
  };

  const archives: ArchiveService = createArchiveService({
    demo: Boolean(config.demo),
    dataDir: config.dataDir,
    dbPath: config.dbPath,
    attachmentsDir: config.attachmentsDir,
    backupDir,
    ...(config.demo ? { oldBackupDir: config.backupDir } : {}),
    afterReset: openSetupWindow,
    // Rule 9: no archive while a roster file with CVs may still be stored; tried again each time.
    beforeArchive: async () => {
      if (!cvsPending) return;
      if (db) await cleanStoredCvs(db);
      if (cvsPending) throw new ArchiveError('server.archives.cvsNotRemoved');
    },
    version: VERSION,
    log,
    getDb: () => (health.status === 'ready' ? db : null),
    reopen: async (swap, beforeClose) => {
      health = { status: 'starting' };
      // Closed while the database changes (a reset or restore); the new one decides whether it
      // comes back on (Codex adversarial review 2026-12-10).
      await network?.close({ drain: true });
      // Same tick as the close: no request runs in between (restore reads the sign-ins it keeps).
      if (db) beforeClose?.(db);
      db?.$client.close();
      db = null;
      let swapError: unknown = null;
      try {
        await swap();
      } catch (err) {
        swapError = err;
      }
      // A swap that failed may have left no database at all: opening would quietly create an
      // empty one and report ready (Antigravity review). Stay failed instead.
      // Nor after a put-back that failed partway: the database and files may not match. The
      // next start finishes it (restore marker; Codex review of 7fa26bd).
      if (swapError instanceof PutBackFailed) {
        health = { status: 'failed', reason: 'startup_failed' };
        log.error('Putting the previous data back failed; restart RailTally to finish it', swapError.cause);
        throw swapError;
      }
      if (swapError && !existsSync(config.dbPath)) {
        health = { status: 'failed', reason: 'startup_failed' };
        log.error('The database file is missing after a failed restore step', swapError);
        throw swapError;
      }
      try {
        const { opened, applied } = openAndPrepare();
        db = opened;
        // A restored archive from an older version may still hold roster files with CVs:
        // removed before anything (a backup) can run again.
        await cleanStoredCvs(opened);
        health = { status: 'ready', migrationsApplied: applied };
        if (network) await network.resume(opened);
      } catch (err) {
        health = { status: 'failed', reason: 'startup_failed' };
        log.error('Reopening the database after a restore failed', err);
        // The caller can put the old database back and reopen again (Codex review #1).
        throw new ReopenFailed(err);
      }
      if (swapError) throw swapError;
    },
  });

  const files = new FileStore(config.attachmentsDir);
  /**
   * Rule 9: drops CVs older versions kept, before the server is ready. If it fails, that's
   * logged and no archive is written until it works (tried again before each one), so CVs never
   * reach a backup (Codex adversarial review 2026-12-09, batch 3).
   */
  const cleanStoredCvs = async (openDb: Db) => {
    try {
      await removeStoredJmriCvs(openDb, files, log);
      cvsPending = false;
    } catch (err) {
      cvsPending = true;
      log.error('Removing stored JMRI CVs failed; archives are refused until it works', err);
    }
  };
  const demo = config.demo
    ? createDemo({ config: config.demo, files, seed, log, place: placeFromFile(config.demo.geoFile, log) })
    : null;
  // The demo install never asks: its visitors aren't administrators, and it's kept current by hand.
  const updates = config.demo
    ? null
    : createUpdateCheck({ getDb: () => (health.status === 'ready' ? db : null), version: VERSION, log });
  // Desktop app: "Serve to my network" (5.2), the same app on a second port for phones.
  let fetchApp: Parameters<typeof serve>[0]['fetch'] = () => new Response(null, { status: 503 });
  const network = config.desktop
    ? createNetworkServe({
        listen: nodeListen((req, env) => fetchApp(req, env)),
        log,
        // Beside the database, outside backups; a reset keeps it (network-cert.ts).
        authority: () => loadOrCreateAuthority(join(config.dataDir, 'network-certificate')),
        tailscale: { run: systemTailscale(), dir: join(config.dataDir, 'network-certificate') },
      })
    : null;
  const app = createApp({
    version: VERSION,
    network,
    updates,
    // Desktop app: only requests addressed to this computer, so a web page can't reach the
    // server through a DNS name it points at 127.0.0.1 (DNS rebinding).
    allowedHosts: config.desktop ? ['127.0.0.1', 'localhost', '[::1]'] : null,
    health: () => health,
    getDb: () => (health.status === 'ready' ? db : null),
    auth: config.auth,
    setup,
    oidc,
    log,
    webDir: config.webDir ?? DEFAULT_WEB_DIR,
    files,
    maxUploadBytes: config.maxUploadBytes,
    catalogUrl: config.catalogUrl,
    archives,
    tempDir: join(config.dataDir, 'tmp'),
    maxRestoreBytes: options.maxRestoreBytes,
    onCollectionCreated: (openDb, collectionId) => {
      if (seed) seedCollection(openDb, collectionId, seed, log);
    },
    // The stored seed version includes the regions, so this loads exactly the newly added ones.
    onRegionsChanged: (openDb, collectionId) => {
      if (seed) seedCollection(openDb, collectionId, seed, log);
    },
    demo,
  });
  fetchApp = app.fetch;
  const server = await new Promise<Server>((resolveListening, reject) => {
    const s = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () =>
      resolveListening(s as Server),
    );
    s.once('error', reject);
  });
  const { port } = server.address() as AddressInfo;
  const url = `http://${config.host.includes(':') ? `[${config.host}]` : config.host}:${port}`;

  let purgeTimer: NodeJS.Timeout | null = null;
  let archiveTimer: NodeJS.Timeout | null = null;
  let demoTimer: NodeJS.Timeout | null = null;
  let updateTimer: NodeJS.Timeout | null = null;
  try {
    // Opens, migrates (backing up first) and brings collections up to the bundled seed
    // version (which never touches your edits).
    // A reset or restore the server stopped in the middle of is finished or undone first.
    await finishInterruptedReset({
      dataDir: config.dataDir,
      dbPath: config.dbPath,
      attachmentsDir: config.attachmentsDir,
      log,
    });
    const interrupted = await recoverInterruptedRestore({
      dataDir: config.dataDir,
      dbPath: config.dbPath,
      attachmentsDir: config.attachmentsDir,
      log,
    });
    let prepared: ReturnType<typeof openAndPrepare>;
    try {
      prepared = openAndPrepare();
    } catch (err) {
      if (!interrupted) throw err;
      log.error('The restored database failed to open', err);
      await interrupted.undo();
      prepared = openAndPrepare();
    }
    await interrupted?.done();
    const { opened, applied } = prepared;
    db = opened;
    const result = { applied };
    // Timers read `db` each time, so they follow the database across a restore.
    purgeTimer = setInterval(() => db && purgeExpiredSessions(db), SESSION_PURGE_INTERVAL);
    purgeTimer.unref();
    if (archivesScheduled(config)) {
      archiveTimer = setInterval(
        () => void archives.tick().catch((err) => log.error('Scheduled archive check failed', err)),
        ARCHIVE_CHECK_INTERVAL,
      );
      archiveTimer.unref();
    }
    if (demo) {
      log.info('Demo install: visitors get private sandboxes (RAILTALLY_DEMO).');
      demoTimer = setInterval(() => void (db && demo.sweep(db)), DEMO_SWEEP_INTERVAL);
      demoTimer.unref();
    }

    if (setupNeeded(db, !!demo)) openSetupWindow();
    await cleanStoredCvs(db);
    health = { status: 'ready', migrationsApplied: result.applied };
    // On again if it was on when the app last closed (a failure to open its port is shown in Settings).
    if (network) await network.resume(db);
    if (updates) {
      updateTimer = setInterval(() => void updates.tick(), UPDATE_CHECK_INTERVAL);
      updateTimer.unref();
      void updates.tick();
    }
    // Says in the log if files are missing from the attachments folder (Settings → Backups
    // lists them); in the background, so a large folder never holds up the start.
    setImmediate(() => void archives.checkAtStart());
    // Fill the demo's pool of ready sandboxes once the server answers.
    if (demo && config.demo?.pool) setImmediate(() => void (db && demo.refill(db)));
  } catch (err) {
    health = { status: 'failed', reason: 'startup_failed' };
    log.error('Startup failed; /healthz will report 503 until this is fixed.', err);
  }

  return {
    url,
    health: () => health,
    db: () => db,
    setupToken: () => setup.token,
    close: () =>
      new Promise<void>((resolveClosed) => {
        if (purgeTimer) clearInterval(purgeTimer);
        if (archiveTimer) clearInterval(archiveTimer);
        if (demoTimer) clearInterval(demoTimer);
        if (updateTimer) clearInterval(updateTimer);
        demo?.stop();
        // The network port closes first, so nothing still runs on it once the database closes.
        void (network?.close() ?? Promise.resolve()).finally(() => {
          server.close(() => {
            // Visit counts still being looked up are saved first (at most the lookup timeout).
            void (demo?.drain() ?? Promise.resolve()).finally(() => {
              db?.$client.close();
              resolveClosed();
            });
          });
          server.closeAllConnections();
        });
      }),
  };
}
