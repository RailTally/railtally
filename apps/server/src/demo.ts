// The demo collection on the server side (decided 2026-11-29): core's loadDemoData fills a
// collection, then the photos in seed-data/demo/photos are attached through the same path as an
// upload (cleaned, thumbnailed, stored once). Used by the demo sandboxes on railtally.app and,
// for screenshots or trying things out, from the command line:
//
//   node apps/server/src/main.ts load-demo "<collection name>"
//
// It adds to the collection you name (which should be a new, empty one); it never deletes.

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Context, DEMO_PHOTOS, linkAttachment, loadDemoData, registerAttachment } from '@railtally/core';
import { type Db, NewerDatabaseError, openDatabase, pendingMigrations } from '@railtally/db';
import { collections, memberships } from '@railtally/db/schema';
import { and, eq } from 'drizzle-orm';
import { ConfigError, loadConfig } from './config.ts';
import { processUpload } from './files/images.ts';
import { FileStore } from './files/store.ts';
import { BUNDLED_SEED_DIR } from './seed.ts';

export const DEMO_PHOTO_DIR = join(BUNDLED_SEED_DIR, 'demo', 'photos');

/**
 * Each demo photo, cleaned and thumbnailed once per server start: every sandbox gets the same
 * photos, and processing them took about 1.6 s of each one (measured 2026-12-03).
 */
const processedPhotos = new Map<string, ReturnType<typeof processUpload>>();
function processedPhoto(path: string): ReturnType<typeof processUpload> {
  let p = processedPhotos.get(path);
  if (!p) {
    p = readFile(path).then((bytes) => processUpload(new Uint8Array(bytes)));
    p.catch(() => processedPhotos.delete(path)); // a failure is retried next time
    processedPhotos.set(path, p);
  }
  return p;
}

/** Fills the collection with the demo data and its photos. */
export async function loadDemoCollection(
  db: Db,
  files: FileStore,
  ctx: Context,
  opts: { today?: string; photoDir?: string } = {},
): Promise<{ items: number; photos: number }> {
  const report = loadDemoData(db, ctx, { today: opts.today });
  const dir = opts.photoDir ?? DEMO_PHOTO_DIR;
  let photos = 0;
  for (const key of DEMO_PHOTOS) {
    const itemId = report.itemIds.get(key);
    const path = join(dir, `${key}.webp`);
    if (!itemId || !existsSync(path)) continue;
    const processed = await processedPhoto(path);
    const attachment = await files.putAndRecord(processed.sha256, processed.bytes, processed.thumbnail, () =>
      registerAttachment(db, ctx, {
        sha256: processed.sha256,
        sizeBytes: processed.bytes.length,
        mimeType: processed.mimeType,
        originalFilename: `${key}.webp`,
        widthPx: processed.widthPx,
        heightPx: processed.heightPx,
        hasThumbnail: processed.thumbnail !== null,
        metadataStripped: processed.metadataStripped,
      }),
    );
    linkAttachment(db, ctx, attachment.id, { target: 'item', targetId: itemId });
    photos++;
  }
  return { items: report.items, photos };
}

export async function runLoadDemo(args: string[]): Promise<void> {
  try {
    const name = args[0];
    if (!name) throw new ConfigError('Usage: load-demo "<collection name>" (a new, empty collection).');
    const config = loadConfig();
    if (!existsSync(config.dbPath)) throw new ConfigError(`No database at ${config.dbPath}. Check RAILTALLY_DATA_DIR.`);
    const db = openDatabase(config.dbPath);
    try {
      const pending = pendingMigrations(db);
      if (pending < 0) throw new ConfigError(new NewerDatabaseError().message);
      if (pending > 0) {
        throw new ConfigError('The database needs upgrading. Start the RailTally server once, then try again.');
      }
      const target = db.select().from(collections).where(eq(collections.name, name)).get();
      if (!target) throw new ConfigError(`No collection named "${name}".`);
      const owner = db
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(and(eq(memberships.collectionId, target.id), eq(memberships.role, 'owner')))
        .get();
      if (!owner) throw new ConfigError(`"${name}" has no owner.`);
      const result = await loadDemoCollection(db, new FileStore(config.attachmentsDir), {
        collectionId: target.id,
        actor: { kind: 'user', userId: owner.userId },
      });
      console.log(`Added the demo collection to "${name}": ${result.items} items, ${result.photos} photos.`);
    } finally {
      db.$client.close();
    }
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  }
}
