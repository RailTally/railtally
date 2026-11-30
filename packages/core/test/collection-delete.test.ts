import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collections, memberships } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applySeed,
  countCollectionRows,
  createItem,
  deleteCollectionData,
  loadDemoData,
  registerAttachment,
  SEED_FILE_ORDER,
  type SeedSet,
  SUCCESSIONS_FILE,
  searchItems,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const SEED_DIR = fileURLToPath(new URL('../../../seed-data/', import.meta.url));
function bundledSeed(): SeedSet {
  const files: Record<string, string> = {};
  for (const name of [...SEED_FILE_ORDER.map(([f]) => f), SUCCESSIONS_FILE]) {
    const path = join(SEED_DIR, name);
    if (existsSync(path)) files[name] = readFileSync(path, 'utf8');
  }
  return { version: 'bundled', files };
}

const file = (sha256: string) => ({
  sha256,
  sizeBytes: 10,
  mimeType: 'image/webp',
  originalFilename: 'x.webp',
  widthPx: 1,
  heightPx: 1,
  hasThumbnail: false,
  metadataStripped: true,
});

describe('deleteCollectionData', { timeout: 60_000 }, () => {
  it('removes every row of the collection and nothing of another', () => {
    const { db, ctx, collectionId, userId } = setup();
    applySeed(db, collectionId, bundledSeed(), undefined, { regions: ['north_america'] });
    loadDemoData(db, ctx, { today: '2026-11-29' });
    db.insert(memberships).values({ collectionId, userId, role: 'owner' }).run();
    registerAttachment(db, ctx, file('a'.repeat(64)));
    registerAttachment(db, ctx, file('b'.repeat(64)));

    // A second collection with an item and a file it shares with the first.
    const other = db
      .insert(collections)
      .values({ name: 'Other', baseCurrency: 'USD', createdBy: userId })
      .returning()
      .get();
    const octx = { collectionId: other.id, actor: ctx.actor };
    const kept = createItem(db, octx, { category: 'accessory', name: 'Kept', status: 'owned' });
    registerAttachment(db, octx, file('b'.repeat(64)));
    expect(countCollectionRows(db, collectionId)).toBeGreaterThan(1000);

    const { filesToRemove } = deleteCollectionData(db, collectionId);

    expect(countCollectionRows(db, collectionId)).toBe(0);
    expect(filesToRemove).toEqual(['a'.repeat(64)]); // 'b' is still used by the other collection
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    const searchRows = db.$client
      .prepare('SELECT count(*) AS n FROM search_index WHERE collection_id = ?')
      .get(collectionId) as { n: number };
    expect(searchRows.n).toBe(0);
    expect(db.$client.prepare('SELECT count(*) AS n FROM item_equipment').get()).toEqual({ n: 0 });

    expect(countCollectionRows(db, other.id)).toBeGreaterThan(0);
    expect(searchItems(db, other.id, 'Kept').map((r) => r.itemId)).toEqual([kept.id]);
  });
});
