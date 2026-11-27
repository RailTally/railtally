import { eq } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { schema } from '../src/index.ts';
import { freshDb, seedCollection, sqliteError } from './helpers.ts';

const tables = (Object.values(schema) as unknown[]).filter((v): v is SQLiteTable => v instanceof SQLiteTable);

describe('migrations', () => {
  it('create every table in the schema plus the search tables', () => {
    const db = freshDb();
    const names = new Set(
      (db.$client.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map(
        (r) => r.name,
      ),
    );
    for (const t of tables) expect(names, getTableConfig(t).name).toContain(getTableConfig(t).name);
    expect(names).toContain('search_index');
    expect(names).toContain('search_codes');
    expect(tables.length).toBe(44);
  });

  it('leave a database that passes integrity and foreign key checks', () => {
    const db = freshDb();
    expect(db.$client.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.$client.pragma('foreign_key_check')).toEqual([]);
    expect(db.$client.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('use unique constraint and index names', () => {
    const checks = tables.flatMap((t) => getTableConfig(t).checks.map((c) => c.name));
    const indexes = tables.flatMap((t) => getTableConfig(t).indexes.map((i) => i.config.name));
    expect(checks.length - new Set(checks).size).toBe(0);
    expect(indexes.length - new Set(indexes).size).toBe(0);
  });
});

describe('items', () => {
  const base = (collectionId: string) => ({
    collectionId,
    category: 'rolling_stock' as const,
    status: 'owned' as const,
    statusChangedAt: Date.now(),
  });

  it('round-trips defaults: JSON, booleans, UUIDv7 ids', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    const item = db.insert(schema.items).values(base(collection.id)).returning().get();
    expect(item.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
    expect(item.customFields).toEqual({});
    expect(item.forSale).toBe(false);
    expect(item.costStatus).toBe('unknown');
    expect(item.version).toBe(1);
  });

  it('keep road numbers as text, leading zeros included', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    const item = db
      .insert(schema.items)
      .values({ ...base(collection.id), currentRoadNumber: '06510' })
      .returning()
      .get();
    const back = db.select().from(schema.items).where(eq(schema.items.id, item.id)).get();
    expect(back?.currentRoadNumber).toBe('06510');
  });

  it('reject values outside a fixed list', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    const err = sqliteError(() =>
      db.$client
        .prepare(
          "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, custom_fields) values ('x', ?, 0, 0, 'rolling_stock', 'bogus', 0, '{}')",
        )
        .run(collection.id),
    );
    expect(err).toMatch(/items_status_check/);
  });

  it('require a draft source exactly when status is draft', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    expect(
      sqliteError(() =>
        db
          .insert(schema.items)
          .values({ ...base(collection.id), status: 'draft' })
          .run(),
      ),
    ).toMatch(/items_draft_has_source_check/);
    expect(
      sqliteError(() =>
        db
          .insert(schema.items)
          .values({ ...base(collection.id), status: 'draft', draftSource: 'mcp' })
          .run(),
      ),
    ).toBeNull();
    expect(
      sqliteError(() =>
        db
          .insert(schema.items)
          .values({ ...base(collection.id), draftSource: 'mcp' })
          .run(),
      ),
    ).toMatch(/items_draft_has_source_check/);
  });

  it('keep condition grades between 1 and 10', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    expect(
      sqliteError(() =>
        db
          .insert(schema.items)
          .values({ ...base(collection.id), conditionGrade: 10 })
          .run(),
      ),
    ).toBeNull();
    expect(
      sqliteError(() =>
        db
          .insert(schema.items)
          .values({ ...base(collection.id), conditionGrade: 11 })
          .run(),
      ),
    ).toMatch(/items_condition_grade_check/);
    expect(
      sqliteError(() =>
        db
          .insert(schema.items)
          .values({ ...base(collection.id), boxConditionGrade: 0 })
          .run(),
      ),
    ).toMatch(/items_box_condition_grade_check/);
  });

  it('never store an amount without its currency', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    expect(
      sqliteError(() =>
        db
          .insert(schema.items)
          .values({ ...base(collection.id), wishlistMaxPriceMinor: 4000 })
          .run(),
      ),
    ).toMatch(/items_wishlist_max_price_minor_currency_check/);
  });

  it('enforce foreign keys', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    expect(
      sqliteError(() =>
        db
          .insert(schema.items)
          .values({ ...base(collection.id), productId: 'does-not-exist' })
          .run(),
      ),
    ).toMatch(/FOREIGN KEY/);
  });

  it('only allow packs to be unit-tracked', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    expect(
      sqliteError(() =>
        db
          .insert(schema.items)
          .values({ ...base(collection.id), role: 'pack', trackingMode: 'lot' })
          .run(),
      ),
    ).toMatch(/items_pack_is_unit_check/);
  });
});

describe('reference lists', () => {
  it('allow one live row per normalized name, ignoring deleted and merged rows', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    const mtl = { collectionId: collection.id, name: 'Micro-Trains Line', nameNorm: 'microtrainsline' };
    const first = db.insert(schema.manufacturers).values(mtl).returning().get();
    expect(sqliteError(() => db.insert(schema.manufacturers).values(mtl).run())).toMatch(/UNIQUE/);

    db.update(schema.manufacturers).set({ deletedAt: Date.now() }).where(eq(schema.manufacturers.id, first.id)).run();
    const second = db.insert(schema.manufacturers).values(mtl).returning().get();

    // A merged tombstone doesn't block the name either.
    const loser = db
      .insert(schema.manufacturers)
      .values({ collectionId: collection.id, name: 'Microtrains', nameNorm: 'microtrains' })
      .returning()
      .get();
    db.update(schema.manufacturers).set({ mergedIntoId: second.id }).where(eq(schema.manufacturers.id, loser.id)).run();
    expect(
      sqliteError(() =>
        db
          .insert(schema.manufacturers)
          .values({ ...mtl, name: 'Microtrains', nameNorm: 'microtrains' })
          .run(),
      ),
    ).toBeNull();
  });

  it('keep global keys unique per collection', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    const row = { collectionId: collection.id, globalKey: 'scale:n', ratio: 160, gaugeMm: 9 };
    db.insert(schema.scales)
      .values({ ...row, name: 'N', nameNorm: 'n' })
      .run();
    expect(
      sqliteError(() =>
        db
          .insert(schema.scales)
          .values({ ...row, name: 'N2', nameNorm: 'n2' })
          .run(),
      ),
    ).toMatch(/UNIQUE/);
  });

  it('scope location names to their parent', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    const loc = (name: string, parentId?: string) => ({
      collectionId: collection.id,
      name,
      nameNorm: name.toLowerCase().replace(/\s/g, ''),
      kind: 'container' as const,
      parentId,
    });
    const shelfA = db.insert(schema.locations).values(loc('Shelf A')).returning().get();
    const shelfB = db.insert(schema.locations).values(loc('Shelf B')).returning().get();
    db.insert(schema.locations).values(loc('Box 1', shelfA.id)).run();
    expect(sqliteError(() => db.insert(schema.locations).values(loc('Box 1', shelfB.id)).run())).toBeNull();
    expect(sqliteError(() => db.insert(schema.locations).values(loc('Box 1', shelfA.id)).run())).toMatch(/UNIQUE/);
  });
});

describe('attachment links', () => {
  it('need exactly one target and at most one primary per target', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    const item = db
      .insert(schema.items)
      .values({ collectionId: collection.id, category: 'locomotive', status: 'owned', statusChangedAt: 0 })
      .returning()
      .get();
    const order = db
      .insert(schema.orders)
      .values({ collectionId: collection.id, orderedOn: '2026-01-15', currency: 'USD' })
      .returning()
      .get();
    const file = db
      .insert(schema.attachments)
      .values({ collectionId: collection.id, sha256: 'ab'.repeat(32), sizeBytes: 10, mimeType: 'image/jpeg' })
      .returning()
      .get();
    const link = { collectionId: collection.id, attachmentId: file.id };

    expect(sqliteError(() => db.insert(schema.attachmentLinks).values(link).run())).toMatch(/one_target/);
    expect(
      sqliteError(() =>
        db
          .insert(schema.attachmentLinks)
          .values({ ...link, itemId: item.id, orderId: order.id })
          .run(),
      ),
    ).toMatch(/one_target/);
    expect(
      sqliteError(() =>
        db
          .insert(schema.attachmentLinks)
          .values({ ...link, itemId: item.id, isPrimary: true })
          .run(),
      ),
    ).toBeNull();
    expect(
      sqliteError(() =>
        db
          .insert(schema.attachmentLinks)
          .values({ ...link, itemId: item.id, isPrimary: true })
          .run(),
      ),
    ).toMatch(/UNIQUE/);
    // The same receipt can attach to the order as well.
    expect(
      sqliteError(() =>
        db
          .insert(schema.attachmentLinks)
          .values({ ...link, orderId: order.id, tag: 'invoice' })
          .run(),
      ),
    ).toBeNull();
  });
});

describe('money', () => {
  it('only allow shipping cost and net received on sales', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    const order = { collectionId: collection.id, orderedOn: '2026-03-01', currency: 'USD' };
    expect(
      sqliteError(() =>
        db
          .insert(schema.orders)
          .values({ ...order, shippingCostMinor: 850 })
          .run(),
      ),
    ).toMatch(/orders_sale_only_fields_check/);
    expect(
      sqliteError(() =>
        db
          .insert(schema.orders)
          .values({ ...order, direction: 'sale', shippingCostMinor: 850, netReceivedMinor: 10500 })
          .run(),
      ),
    ).toBeNull();
  });

  it('require an item on item lines', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    const order = db
      .insert(schema.orders)
      .values({ collectionId: collection.id, orderedOn: '2026-03-01', currency: 'USD' })
      .returning()
      .get();
    expect(
      sqliteError(() =>
        db
          .insert(schema.orderLines)
          .values({ collectionId: collection.id, orderId: order.id, lineNo: 1, kind: 'item' })
          .run(),
      ),
    ).toMatch(/item_line_has_item/);
    expect(
      sqliteError(() =>
        db
          .insert(schema.orderLines)
          .values({
            collectionId: collection.id,
            orderId: order.id,
            lineNo: 1,
            kind: 'expense',
            description: 'Plywood',
          })
          .run(),
      ),
    ).toBeNull();
  });
});

describe('settings', () => {
  it('allow one value per key per collection, and one install-wide', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    const other = db.insert(schema.collections).values({ name: 'Club', baseCurrency: 'USD' }).returning().get();
    const key = 'display.condition_scale';
    db.insert(schema.settings).values({ collectionId: collection.id, key, value: 'plain' }).run();
    expect(
      sqliteError(() => db.insert(schema.settings).values({ collectionId: other.id, key, value: 'collector' }).run()),
    ).toBeNull();
    expect(
      sqliteError(() => db.insert(schema.settings).values({ collectionId: collection.id, key, value: 'x' }).run()),
    ).toMatch(/UNIQUE/);
    db.insert(schema.settings).values({ key: 'auth.mode', value: 'local' }).run();
    expect(sqliteError(() => db.insert(schema.settings).values({ key: 'auth.mode', value: 'oidc' }).run())).toMatch(
      /UNIQUE/,
    );
  });
});

describe('track movements', () => {
  it('need a bucket and a positive piece count', () => {
    const db = freshDb();
    const { collection } = seedCollection(db);
    const lot = db
      .insert(schema.items)
      .values({
        collectionId: collection.id,
        category: 'track',
        trackingMode: 'lot',
        status: 'owned',
        statusChangedAt: 0,
      })
      .returning()
      .get();
    const mv = { collectionId: collection.id, itemId: lot.id, occurredOn: '2026-02-01', reason: 'purchase' as const };
    expect(
      sqliteError(() =>
        db
          .insert(schema.trackMovements)
          .values({ ...mv, pieces: 4 })
          .run(),
      ),
    ).toMatch(/has_bucket/);
    expect(
      sqliteError(() =>
        db
          .insert(schema.trackMovements)
          .values({ ...mv, toBucket: 'sealed', pieces: 0 })
          .run(),
      ),
    ).toMatch(/track_movements_pieces_check/);
    expect(
      sqliteError(() =>
        db
          .insert(schema.trackMovements)
          .values({ ...mv, toBucket: 'sealed', pieces: 8 })
          .run(),
      ),
    ).toBeNull();
  });
});

describe('search tables', () => {
  it('find partial catalog numbers and ignore accents', () => {
    const db = freshDb();
    const sqlite = db.$client;
    sqlite
      .prepare('insert into search_codes (item_id, collection_id, codes) values (?, ?, ?)')
      .run('i1', 'c1', '176-8521 1768521 BNSF 12345');
    sqlite
      .prepare('insert into search_index (item_id, collection_id, body) values (?, ?, ?)')
      .run('i2', 'c1', 'Société Nationale boxcar');
    expect(sqlite.prepare("select item_id from search_codes where codes match '8521'").all()).toEqual([
      { item_id: 'i1' },
    ]);
    expect(sqlite.prepare("select item_id from search_index where body match 'societe'").all()).toEqual([
      { item_id: 'i2' },
    ]);
  });
});
