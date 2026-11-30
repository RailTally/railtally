import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applySeed, DEMO_PHOTOS, listAttachments } from '@railtally/core';
import { openDatabase, runMigrations } from '@railtally/db';
import { collections, users } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDemoCollection } from '../src/demo.ts';
import { FileStore } from '../src/files/store.ts';
import { loadSeedSet } from '../src/seed.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('demo collection with photos', { timeout: 60_000 }, () => {
  it('loads the data and attaches every photo, cleaned and thumbnailed', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db, { backupDir: null });
    const user = db.insert(users).values({ displayName: 'Demo' }).returning().get();
    const col = db
      .insert(collections)
      .values({ name: 'Demo', baseCurrency: 'USD', createdBy: user.id })
      .returning()
      .get();
    const seed = loadSeedSet();
    if (!seed) throw new Error('bundled seed missing');
    applySeed(db, col.id, seed, undefined, { regions: ['north_america'] });

    const dir = mkdtempSync(join(tmpdir(), 'rt-demo-'));
    dirs.push(dir);
    const ctx = { collectionId: col.id, actor: { kind: 'user' as const, userId: user.id } };
    const result = await loadDemoCollection(db, new FileStore(dir), ctx, { today: '2026-11-29' });
    expect(result.photos).toBe(DEMO_PHOTOS.length);
    expect(result.items).toBeGreaterThan(50);

    const links = db.$client.prepare('select item_id from attachment_links where item_id is not null').all() as {
      item_id: string;
    }[];
    expect(links).toHaveLength(DEMO_PHOTOS.length);
    const first = listAttachments(db, col.id, 'item', links[0]?.item_id ?? '');
    expect(first[0]).toMatchObject({ isPrimary: true });
    expect(first[0]?.attachment).toMatchObject({ hasThumbnail: true, metadataStripped: true });
    db.$client.close();
  });
});
