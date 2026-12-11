// Moving and giving away items (decided 2026-11-28). Browser logins only (API tokens, and so
// Claude, can't move things out of a collection).
//
//   POST /api/collections/:collectionId/items/transfer
//        { targetCollectionId, itemIds, mode: 'move' | 'give_away', include } -> { itemIds, ... }
//        Another collection on this install. You must be able to edit both.
//   POST /api/collections/:collectionId/items/transfer-check
//        { itemIds, mode, withLoads? } -> { problems: [...], loads: [...] }  (what would stop it, shown
//        before confirming; loads riding on the items that aren't picked, to offer taking them along)
//   POST /api/collections/:collectionId/items/transfer-export
//        { itemIds, mode: 'copy' | 'give_away', include, toName?, requestId? } -> .zip download
//        A file for another RailTally install: package.json + files/<sha256> (+ thumbs/).
//        A give-away with a requestId (a UUID the browser picks) keeps its file for a day, so
//        the same request sent again (its reply was lost) gets the same file back instead of
//        failing on items already given away.
//   DELETE /api/collections/:collectionId/items/transfer-export/:requestId
//        The browser has the file: the kept copy goes.
//   POST /api/collections/:collectionId/items/transfer-import   multipart `file` (the .zip)
//        -> { itemIds, createdReferences, createdProducts, photos }

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  applyTransferPackage,
  buildTransferPackage,
  CoreError,
  getItem,
  giveAwayRecorded,
  loadsLeftBehind,
  markGivenAway,
  msg,
  parseTransferPackage,
  type TransferFile,
  type TransferInclude,
  type TransferPackage,
  transferItems,
  transferProblems,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { unzipLimited, ZipTooLargeError } from '@railtally/importers';
import { strFromU8, strToU8, zipSync } from 'fflate';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import { membershipsFor } from '../auth/api-tokens.ts';
import { processUpload, UnsupportedFileError } from '../files/images.ts';
import type { FileStore } from '../files/store.ts';
import { say } from '../say.ts';

const BASE = '/api/collections/:collectionId/items';
const SHA = /^[0-9a-f]{64}$/;

function includeOf(value: unknown): TransferInclude {
  const v = (value ?? {}) as Partial<Record<keyof TransferInclude, unknown>>;
  return {
    photos: v.photos !== false,
    details: v.details !== false,
    history: v.history !== false,
    paid: v.paid !== false,
  };
}

const ids = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string').slice(0, 2000) : [];

/**
 * The picked items, plus the loads riding on them when `withLoads` (§13 2026-12-11). Null when
 * those loads aren't the ones the dialog showed (`loadIds`, from its check): one put on a car
 * since would otherwise be left behind, or taken along, unseen.
 */
function withLoadsOf(db: Db, collectionId: string, b: Record<string, unknown>): string[] | null {
  const picked = ids(b.itemIds);
  const current = loadsLeftBehind(db, collectionId, picked).map((l) => l.id);
  if (Array.isArray(b.loadIds)) {
    // The whole list: the check doesn't cap it either.
    const seen = b.loadIds.filter((x): x is string => typeof x === 'string');
    if (seen.length !== current.length || seen.some((id) => !current.includes(id))) return null;
  }
  return b.withLoads === true ? [...picked, ...current] : picked;
}

/** A give-away refused because the loads riding on its items changed since the dialog's check. */
const LOADS_CHANGED = Symbol('loads changed');

/** How long a give-away file is kept for a retry; it holds what was paid, so not longer. */
const GIVE_AWAY_KEPT_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** An items file may be this many times the single-upload limit (it carries photos). */
const TRANSFER_UPLOAD_FACTOR = 10;

/** better-sqlite3 marks CHECK, foreign key, UNIQUE and NOT NULL failures with these codes. */
const isConstraintError = (err: unknown) =>
  err instanceof Error && String((err as { code?: unknown }).code ?? '').startsWith('SQLITE_CONSTRAINT');

export function transferRoutes(
  getDb: () => Db | null,
  getStore: () => FileStore | null,
  maxUploadBytes: number,
  scratchDir: string,
) {
  // One folder per collection, so a file is only ever handed back to its own collection.
  const giveAwayDir = path.join(scratchDir, 'give-away');
  const keptFile = (collectionId: string, requestId: unknown) =>
    typeof requestId === 'string' && UUID.test(requestId) && UUID.test(collectionId)
      ? path.join(giveAwayDir, collectionId, `${requestId}.zip`)
      : null;
  /** Removes kept files older than a day (at start and every hour). */
  const sweep = async () => {
    const files = await readdir(giveAwayDir, { recursive: true, withFileTypes: true }).catch(() => []);
    for (const e of files) {
      if (!e.isFile()) continue;
      const full = path.join(e.parentPath, e.name);
      const s = await stat(full).catch(() => null);
      if (s && Date.now() - s.mtimeMs > GIVE_AWAY_KEPT_MS) await rm(full, { force: true }).catch(() => {});
    }
  };
  const sweepQuietly = () => {
    sweep().catch(() => {});
  };
  /** Give-aways with a request id that are still being made, by kept-file path. */
  const inFlight = new Map<string, Promise<Uint8Array | string[] | typeof LOADS_CHANGED>>();
  sweepQuietly();
  setInterval(sweepQuietly, 60 * 60 * 1000).unref();
  const routes = new Hono<CollectionEnv>();
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>, collectionId = c.get('collection').id) => ({
    collectionId,
    actor: actorFor(c.var),
  });
  const browserOnly = (c: Context<CollectionEnv>) =>
    c.get('apiToken') ? c.json({ error: 'forbidden', ...say('server.transfer.moveItemsRailtallyApp') }, 403) : null;
  const body = async (c: Context<CollectionEnv>) =>
    ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;

  routes.post(`${BASE}/transfer-check`, write, async (c) => {
    const refused = browserOnly(c);
    if (refused) return refused;
    const b = await body(c);
    const mode = b.mode === 'give_away' ? 'give_away' : b.mode === 'copy' ? 'copy' : 'move';
    const db = c.get('db');
    const collectionId = c.get('collection').id;
    const picked = ids(b.itemIds);
    // Loads riding on the picked cars: offered to take along; with `withLoads` they're checked too.
    const loads = loadsLeftBehind(db, collectionId, picked);
    const all = b.withLoads === true ? [...picked, ...loads.map((l) => l.id)] : picked;
    return c.json({
      problems: transferProblems(db, collectionId, all, mode),
      loads: loads.map((l) => ({ id: l.id, displayName: l.displayName, roadNumber: l.roadNumber })),
    });
  });

  routes.post(`${BASE}/transfer`, write, async (c) => {
    const refused = browserOnly(c);
    if (refused) return refused;
    const b = await body(c);
    const db = c.get('db');
    const user = c.get('user');
    const targetId = typeof b.targetCollectionId === 'string' ? b.targetCollectionId : '';
    const target = user ? membershipsFor(db, user.id).find((m) => m.collectionId === targetId) : undefined;
    if (!target) return c.json({ error: 'not_found', ...say('server.transfer.suchCollection') }, 404);
    if (target.role === 'viewer') {
      return c.json({ error: 'forbidden', ...say('server.transfer.youTAddItems') }, 403);
    }
    const mode = b.mode === 'give_away' ? 'give_away' : 'move';
    const itemIds = withLoadsOf(db, c.get('collection').id, b);
    if (!itemIds) return c.json({ error: 'conflict', ...say('server.transfer.loadsChanged') }, 409);
    return c.json(transferItems(db, ctx(c), ctx(c, targetId), itemIds, { mode, include: includeOf(b.include) }));
  });

  routes.post(`${BASE}/transfer-export`, write, async (c) => {
    const refused = browserOnly(c);
    if (refused) return refused;
    const store = getStore();
    if (!store) return c.json({ error: 'starting' }, 503);
    const b = await body(c);
    const db = c.get('db');
    const mode = b.mode === 'give_away' ? 'give_away' : 'copy';
    // Null when the loads riding on them changed since the dialog's check: refused below, except
    // for a give-away being sent again (its kept file is what was given).
    const expanded = withLoadsOf(db, c.get('collection').id, b);
    const itemIds = expanded ?? ids(b.itemIds);
    const loadsChanged = say('server.transfer.loadsChanged');
    // The loads riding on the picked items when the file is made. Checked again where the items
    // are marked given away, in that transaction (also when a retry finishes a stopped one): a
    // load put on a car meanwhile would otherwise be let go without being in the file.
    const picked = ids(b.itemIds);
    const loadSnapshot = loadsLeftBehind(db, c.get('collection').id, picked).map((l) => l.id);
    const loadsGuardFor = (pickedIds: string[], snapshot: string[]) => (t: Db) => {
      const now = loadsLeftBehind(t, c.get('collection').id, pickedIds).map((l) => l.id);
      if (now.length !== snapshot.length || now.some((id) => !snapshot.includes(id))) {
        throw new CoreError('version_conflict', msg('server.transfer.loadsChanged'));
      }
    };
    const loadsGuard = loadsGuardFor(picked, loadSnapshot);
    const isLoadsChanged = (err: unknown) =>
      err instanceof CoreError && err.messageKey === 'server.transfer.loadsChanged';
    const day = new Date().toISOString().slice(0, 10);
    const send = (zip: Uint8Array) =>
      c.body(zip as Uint8Array<ArrayBuffer>, 200, {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="railtally-items-${day}.zip"`,
      });
    const collectionId = c.get('collection').id;
    const toName =
      typeof b.toName === 'string' && b.toName.trim() ? b.toName.trim().slice(0, 120) : 'another collection';
    const build = async () => {
      const pkg = buildTransferPackage(db, collectionId, itemIds, { mode, include: includeOf(b.include) });
      const entries: Record<string, Uint8Array> = { 'package.json': strToU8(JSON.stringify(pkg)) };
      for (const f of pkg.files) {
        const bytes = await store.read(f.sha256);
        if (bytes) entries[`files/${f.sha256}`] = new Uint8Array(bytes);
        if (f.hasThumbnail) {
          const thumb = await store.read(f.sha256, true);
          if (thumb) entries[`thumbs/${f.sha256}`] = new Uint8Array(thumb);
        }
      }
      // Photos are already compressed: store them, deflate only the package.
      const zip = zipSync(entries, { level: 0 });
      return { zip, given: pkg.items.filter((i) => !i.row.partOfItemId).map((i) => i.sourceId) };
    };
    if (mode === 'copy') {
      if (!expanded) return c.json({ error: 'conflict', ...loadsChanged }, 409);
      return send((await build()).zip);
    }

    const kept = keptFile(collectionId, b.requestId);
    if (!kept) {
      if (!expanded) return c.json({ error: 'conflict', ...loadsChanged }, 409);
      const problems = transferProblems(db, collectionId, itemIds, 'give_away');
      if (problems.length) return c.json({ error: 'validation_failed', message: problems[0], problems }, 400);
      const { zip, given } = await build();
      markGivenAway(db, ctx(c), given, toName, undefined, loadsGuard);
      return send(zip);
    }
    // With a request id. The same request sent again (no answer came back) waits for the first
    // if it's still running, then gets the same file; nothing is given away twice.
    let running = inFlight.get(kept);
    if (!running) {
      running = (async (): Promise<Uint8Array | string[] | typeof LOADS_CHANGED> => {
        const requestId = b.requestId as string; // checked by keptFile
        const again = await readFile(kept).catch(() => null);
        if (again) {
          // Marked already (recorded with the status changes, in one transaction): the same file.
          // An item put back to Owned since is never given away again (plain Codex review of 7b91991).
          if (giveAwayRecorded(db, collectionId, requestId)) return new Uint8Array(again);
          // Published, but the server stopped before marking the items: finish that.
          const note = await readFile(`${kept}.json`, 'utf8')
            .then(
              (t) =>
                JSON.parse(t) as {
                  given: string[];
                  toName: string;
                  marked?: boolean;
                  picked?: string[];
                  loads?: string[];
                },
            )
            .catch(() => null);
          // A note from before audit_log recorded it, saying it finished.
          if (note?.marked === true) return new Uint8Array(again);
          if (note) {
            const owned = note.given.filter((id) => {
              try {
                return getItem(db, collectionId, id).status === 'owned';
              } catch {
                return false; // gone since
              }
            });
            // Notes from before 2026-12-11 have no load snapshot to check.
            const guard = note.picked && note.loads ? loadsGuardFor(note.picked, note.loads) : undefined;
            try {
              markGivenAway(db, ctx(c), owned, note.toName, requestId, guard);
            } catch (err) {
              if (!isLoadsChanged(err)) throw err;
              await rm(kept, { force: true });
              await rm(`${kept}.json`, { force: true });
              return LOADS_CHANGED;
            }
            return new Uint8Array(again);
          }
          // No note to go on: start this request again from scratch (refused below if the items
          // are no longer owned).
          await rm(kept, { force: true });
        }
        if (!expanded) return LOADS_CHANGED;
        const problems = transferProblems(db, collectionId, itemIds, 'give_away');
        if (problems.length) return problems;
        const { zip, given } = await build();
        // Published before the items are marked: a full disk refuses the give-away instead of
        // losing its file, and a stop in between is finished by the retry (above).
        await mkdir(path.dirname(kept), { recursive: true });
        await writeFile(`${kept}.json`, JSON.stringify({ given, toName, picked, loads: loadSnapshot }));
        await writeFile(`${kept}.part`, zip);
        await rename(`${kept}.part`, kept);
        try {
          markGivenAway(db, ctx(c), given, toName, requestId, loadsGuard);
        } catch (err) {
          await rm(kept, { force: true });
          await rm(`${kept}.json`, { force: true });
          if (isLoadsChanged(err)) return LOADS_CHANGED;
          throw err;
        }
        return zip;
      })().finally(() => inFlight.delete(kept));
      inFlight.set(kept, running);
    }
    const result = await running;
    if (result === LOADS_CHANGED) return c.json({ error: 'conflict', ...loadsChanged }, 409);
    if (Array.isArray(result)) {
      return c.json({ error: 'validation_failed', message: result[0], problems: result }, 400);
    }
    return send(result);
  });

  routes.delete(`${BASE}/transfer-export/:requestId`, write, async (c) => {
    const refused = browserOnly(c);
    if (refused) return refused;
    const kept = keptFile(c.get('collection').id, c.req.param('requestId'));
    if (kept) {
      await rm(kept, { force: true });
      await rm(`${kept}.json`, { force: true });
    }
    return c.body(null, 204);
  });

  routes.post(
    `${BASE}/transfer-import`,
    write,
    // An items file carries photos, so it may be bigger than a single upload.
    bodyLimit({
      maxSize: maxUploadBytes * TRANSFER_UPLOAD_FACTOR,
      onError: (c) => c.json({ error: 'too_large', ...say('server.transfer.fileTooBigImport') }, 413),
    }),
    async (c) => {
      const refused = browserOnly(c);
      if (refused) return refused;
      const store = getStore();
      if (!store) return c.json({ error: 'starting' }, 503);
      const form = await c.req.parseBody().catch(() => null);
      const file = form?.file;
      if (!(file instanceof File)) {
        return c.json({ error: 'validation_failed', ...say('server.transfer.chooseRailtallyItemsFile') }, 400);
      }
      let entries: Record<string, Uint8Array>;
      try {
        // Photos are stored uncompressed in these files, so they unpack to about the size of
        // the upload itself: allow as much as the upload may be (L2 review C7; it was 2x the
        // single-file limit, so files with more than ~60 MB of photos uploaded but couldn't
        // be imported).
        entries = unzipLimited(new Uint8Array(await file.arrayBuffer()), {
          maxTotalBytes: maxUploadBytes * TRANSFER_UPLOAD_FACTOR,
        });
      } catch (err) {
        if (err instanceof ZipTooLargeError) {
          return c.json({ error: 'too_large', ...say('server.transfer.fileTooLarge') }, 413);
        }
        return c.json({ error: 'validation_failed', ...say('server.transfer.fileIsnTZip') }, 400);
      }
      const json = entries['package.json'];
      const notItemsFile = () =>
        c.json({ error: 'validation_failed', ...say('server.transfer.isnTRailtallyItems') }, 400);
      if (!json) return notItemsFile();
      // Check the whole package before writing anything (L2 review A3).
      let pkg: TransferPackage;
      try {
        pkg = parseTransferPackage(JSON.parse(strFromU8(json)));
      } catch {
        return notItemsFile();
      }
      // Each photo goes through the same processing as an upload: only real photos and PDFs,
      // metadata (EXIF/GPS) stripped, a fresh thumbnail. What the file says about a photo
      // (type, size, "metadata stripped") is never used. Only files whose bytes match their
      // name are considered.
      const stored = new Map<string, TransferFile>();
      // Every file stored is held until the import has written its rows (or failed), so
      // emptying the trash elsewhere meanwhile can't delete one of them.
      const releases: (() => void)[] = [];
      try {
        for (const f of pkg.files) {
          const bytes = entries[`files/${f.sha256}`];
          if (!SHA.test(f.sha256) || !bytes || stored.has(f.sha256)) continue;
          if (createHash('sha256').update(bytes).digest('hex') !== f.sha256) continue;
          let processed: Awaited<ReturnType<typeof processUpload>>;
          try {
            processed = await processUpload(bytes);
          } catch (err) {
            if (err instanceof UnsupportedFileError) continue;
            throw err;
          }
          releases.push(await store.put(processed.sha256, processed.bytes, processed.thumbnail));
          stored.set(f.sha256, {
            sha256: processed.sha256,
            sizeBytes: processed.bytes.length,
            mimeType: processed.mimeType,
            originalFilename: f.originalFilename,
            widthPx: processed.widthPx,
            heightPx: processed.heightPx,
            hasThumbnail: processed.thumbnail !== null,
            metadataStripped: processed.metadataStripped,
          });
        }
        try {
          const result = applyTransferPackage(c.get('db'), ctx(c), pkg, (sha) => stored.get(sha) ?? null);
          return c.json({ ...result, photos: stored.size }, 201);
        } catch (err) {
          // A value the database refuses (unknown status, broken link...) means the file was
          // damaged or edited by hand. Nothing was saved: it all runs in one transaction.
          if (isConstraintError(err)) return notItemsFile();
          throw err;
        }
      } finally {
        for (const release of releases) release();
      }
    },
  );

  return routes;
}
