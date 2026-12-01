// Moving and giving away items (decided 2026-11-28). Browser logins only (API tokens, and so
// Claude, can't move things out of a collection).
//
//   POST /api/collections/:collectionId/items/transfer
//        { targetCollectionId, itemIds, mode: 'move' | 'give_away', include } -> { itemIds, ... }
//        Another collection on this install. You must be able to edit both.
//   POST /api/collections/:collectionId/items/transfer-check
//        { itemIds, mode } -> { problems: [...] }  (what would stop it, shown before confirming)
//   POST /api/collections/:collectionId/items/transfer-export
//        { itemIds, mode: 'copy' | 'give_away', include, toName? } -> .zip download
//        A file for another RailTally install: package.json + files/<sha256> (+ thumbs/).
//   POST /api/collections/:collectionId/items/transfer-import   multipart `file` (the .zip)
//        -> { itemIds, createdReferences, createdProducts, photos }

import { createHash } from 'node:crypto';
import {
  applyTransferPackage,
  buildTransferPackage,
  markGivenAway,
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

/** An items file may be this many times the single-upload limit (it carries photos). */
const TRANSFER_UPLOAD_FACTOR = 10;

/** better-sqlite3 marks CHECK, foreign key, UNIQUE and NOT NULL failures with these codes. */
const isConstraintError = (err: unknown) =>
  err instanceof Error && String((err as { code?: unknown }).code ?? '').startsWith('SQLITE_CONSTRAINT');

export function transferRoutes(getDb: () => Db | null, getStore: () => FileStore | null, maxUploadBytes: number) {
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
    return c.json({ problems: transferProblems(c.get('db'), c.get('collection').id, ids(b.itemIds), mode) });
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
    return c.json(transferItems(db, ctx(c), ctx(c, targetId), ids(b.itemIds), { mode, include: includeOf(b.include) }));
  });

  routes.post(`${BASE}/transfer-export`, write, async (c) => {
    const refused = browserOnly(c);
    if (refused) return refused;
    const store = getStore();
    if (!store) return c.json({ error: 'starting' }, 503);
    const b = await body(c);
    const db = c.get('db');
    const mode = b.mode === 'give_away' ? 'give_away' : 'copy';
    const itemIds = ids(b.itemIds);
    if (mode === 'give_away') {
      const problems = transferProblems(db, c.get('collection').id, itemIds, 'give_away');
      if (problems.length) return c.json({ error: 'validation_failed', message: problems[0], problems }, 400);
    }
    const pkg = buildTransferPackage(db, c.get('collection').id, itemIds, { mode, include: includeOf(b.include) });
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
    if (mode === 'give_away') {
      const toName =
        typeof b.toName === 'string' && b.toName.trim() ? b.toName.trim().slice(0, 120) : 'another collection';
      markGivenAway(
        db,
        ctx(c),
        pkg.items.filter((i) => !i.row.partOfItemId).map((i) => i.sourceId),
        toName,
      );
    }
    const day = new Date().toISOString().slice(0, 10);
    return c.body(zip, 200, {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="railtally-items-${day}.zip"`,
    });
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
        await store.put(processed.sha256, processed.bytes, processed.thumbnail);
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
    },
  );

  return routes;
}
