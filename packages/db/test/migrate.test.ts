import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type Db,
  MIGRATIONS_DIR,
  NewerDatabaseError,
  openDatabase,
  pendingMigrations,
  prunePreMigrationBackups,
  runMigrations,
} from '../src/index.ts';

const dirs: string[] = [];
const open: Db[] = [];

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'railtally-test-'));
  dirs.push(dir);
  return dir;
}
function openTracked(path: string) {
  const db = openDatabase(path);
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) if (db.$client.open) db.$client.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * Builds a database as an older release left it: every migration except the newest.
 * Works no matter how many migrations exist, by applying a copy of the migrations
 * folder whose journal stops one entry short.
 */
function migrateAllButNewest(db: Db, upTo?: string) {
  const older = tempDir();
  cpSync(MIGRATIONS_DIR, older, { recursive: true });
  const journalPath = join(older, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
  // Without `upTo`, every migration but the newest; with it, every migration before that one.
  const stop = upTo ? journal.entries.findIndex((e) => e.tag === upTo) : journal.entries.length - 1;
  journal.entries = journal.entries.slice(0, stop);
  writeFileSync(journalPath, JSON.stringify(journal));
  migrate(db, { migrationsFolder: older });
}

describe('runMigrations', () => {
  it('keeps rows that point at a table a migration rebuilds (foreign keys stay intact)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    // Pinned to the state before 0025, which rebuilds items and products: a later migration
    // that only adds an index must not quietly take that rebuild out of this test.
    migrateAllButNewest(db, '0025_layout_categories');
    const sql = db.$client;
    const now = Date.now();
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Trains', 'USD', ?, ?)",
      )
      .run(now, now);
    sql
      .prepare(
        "insert into road_names (id, collection_id, created_at, updated_at, name, name_norm, aliases, kind) values ('r1', 'c1', ?, ?, 'US Navy', 'usnavy', '[]', 'regional')",
      )
      .run(now, now);
    sql
      .prepare(
        "insert into manufacturers (id, collection_id, created_at, updated_at, name, name_norm, aliases) values ('m1', 'c1', ?, ?, 'Kato', 'kato', '[]')",
      )
      .run(now, now);
    sql
      .prepare(
        "insert into products (id, collection_id, created_at, updated_at, category, name, manufacturer_id, attributes, local_overrides) values ('p1', 'c1', ?, ?, 'locomotive', 'SD40-2', 'm1', '{}', '{}')",
      )
      .run(now, now);
    sql
      .prepare(
        "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, current_road_name_id, product_id, custom_fields) values ('i1', 'c1', ?, ?, 'locomotive', 'owned', ?, 'r1', 'p1', '{}')",
      )
      .run(now, now, now);
    const result = runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(result.applied).toBeGreaterThanOrEqual(1);
    expect(sql.prepare("select current_road_name_id as r from items where id = 'i1'").get()).toEqual({ r: 'r1' });
    expect(sql.prepare("select manufacturer_id as m from products where id = 'p1'").get()).toEqual({ m: 'm1' });
    expect(sql.pragma('foreign_key_check')).toEqual([]);
    expect(sql.pragma('foreign_keys', { simple: true })).toBe(1);
    // The rebuilt table still enforces references.
    expect(() => sql.prepare("update items set current_road_name_id = 'missing' where id = 'i1'").run()).toThrow(
      /FOREIGN KEY/,
    );
  });

  it('keeps series links when 0038 rebuilds series_entries, and their key cascades (data-model §4 series)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0038_series_drop_product_id');
    const sql = db.$client;
    const run = (q: string) => sql.prepare(q).run();
    run(
      "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Trains', 'USD', 0, 0)",
    );
    run(
      "insert into products (id, collection_id, created_at, updated_at, category, name, attributes, local_overrides) values ('p1', 'c1', 0, 0, 'rolling_stock', 'Ohio', '{}', '{}')",
    );
    for (const s of ['s1', 's2']) {
      run(
        `insert into series (id, collection_id, created_at, updated_at, name, name_norm, aliases) values ('${s}', 'c1', 0, 0, '${s}', '${s}', '[]')`,
      );
    }
    run(
      "insert into series_entries (id, collection_id, created_at, updated_at, series_id, position, number, number_norm, label) values ('e1', 'c1', 0, 0, 's1', 14, '14', '14', 'Ohio')",
    );
    run(
      "insert into series_entry_products (id, collection_id, entry_id, series_id, product_id, created_at) values ('l1', 'c1', 'e1', 's1', 'p1', 0)",
    );
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(sql.pragma('foreign_key_check')).toEqual([]);
    // Moving the entry to another series carries its link along (ON UPDATE CASCADE).
    run("update series_entries set series_id = 's2' where id = 'e1'");
    expect(sql.prepare("select series_id as s from series_entry_products where id = 'l1'").get()).toEqual({ s: 's2' });
    // A link can't claim a series its entry isn't in.
    expect(() => run("update series_entry_products set series_id = 's1' where id = 'l1'")).toThrow(/FOREIGN KEY/);
    // Deleting the entry takes its link.
    run("delete from series_entries where id = 'e1'");
    expect(sql.prepare('select count(*) as n from series_entry_products').get()).toEqual({ n: 0 });
  });

  it('indexes attachments by file on an existing database (0026, data-model §13 2026-12-09)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0026_attachments_sha256_index');
    db.$client
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Trains', 'USD', 0, 0)",
      )
      .run();
    runMigrations(db, { backupDir: join(dir, 'backups') });
    const plan = db.$client.prepare("explain query plan select id from attachments where sha256 = 'x'").all() as {
      detail: string;
    }[];
    expect(plan.map((p) => p.detail).join(' ')).toMatch(/attachments_sha256_idx/);
  });

  it('clears copy details on counted track and keeps its price (0031, data-model §13 2026-12-11)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0031_counted_track_only_the_piece');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Trains', 'USD', 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into locations (id, collection_id, created_at, updated_at, name, name_norm, aliases, kind) values ('l1', 'c1', 0, 0, 'Drawer', 'drawer', '[]', 'storage')",
      )
      .run();
    const item = sql.prepare(
      "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, tracking_mode, location_id, condition_grade, acquired_on, acquired_precision, for_sale, price_paid_minor, price_paid_currency, custom_fields) values (?, 'c1', 0, 0, 'track', 'owned', 0, ?, 'l1', 9, '2026-01-02', 'day', 1, 1500, 'USD', '{}')",
    );
    item.run('lot', 'lot');
    item.run('unit', 'unit');
    sql
      .prepare(
        "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, tracking_mode, acquired_on, acquired_precision, custom_fields) values ('unpriced', 'c1', 0, 0, 'track', 'owned', 0, 'lot', '2026-01-02', 'day', '{}')",
      )
      .run();
    runMigrations(db, { backupDir: join(dir, 'backups') });
    const row = (id: string) =>
      sql
        .prepare(
          'select location_id as l, condition_grade as g, acquired_on as a, for_sale as s, price_paid_minor as p from items where id = ?',
        )
        .get(id);
    // A kept price keeps its date: its exchange rate is looked up on it (Codex review of e57469c).
    expect(row('lot')).toEqual({ l: null, g: null, a: '2026-01-02', s: 0, p: 1500 });
    expect(row('unpriced')).toEqual({ l: null, g: null, a: null, s: 0, p: null });
    expect(row('unit')).toEqual({ l: 'l1', g: 9, a: '2026-01-02', s: 1, p: 1500 });
    // 0031 queued the lot that lost its location; 0041 queues every lot (its cleared note, M1).
    expect(sql.prepare('select item_id as i from search_pending order by item_id').all()).toEqual([
      { i: 'lot' },
      { i: 'unpriced' },
    ]);
  });

  it('queues every counted track lot for search again (0041, Antigravity review M1)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0041_requeue_lot_search');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Trains', 'USD', 0, 0)",
      )
      .run();
    const item = sql.prepare(
      "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, tracking_mode, custom_fields) values (?, 'c1', 0, 0, 'track', 'owned', 0, ?, '{}')",
    );
    item.run('lot', 'lot');
    item.run('unit', 'unit');
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(sql.prepare('select item_id as i from search_pending').all()).toEqual([{ i: 'lot' }]);
  });

  it('marks purchase lines of still-preordered items as shipping later (0044, data-model §13 2026-12-18)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0044_order_line_ships_later');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Trains', 'USD', 0, 0)",
      )
      .run();
    const item = sql.prepare(
      "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, custom_fields) values (?, 'c1', 0, 0, 'rolling_stock', ?, 0, '{}')",
    );
    item.run('pre', 'preordered');
    item.run('own', 'owned');
    const order = sql.prepare(
      "insert into orders (id, collection_id, created_at, updated_at, direction, ordered_on, currency) values (?, 'c1', 0, 0, ?, '2026-12-01', 'USD')",
    );
    order.run('buy', 'purchase');
    order.run('sell', 'sale');
    const line = sql.prepare(
      "insert into order_lines (id, collection_id, order_id, line_no, kind, item_id, description, created_at, updated_at) values (?, 'c1', ?, ?, ?, ?, ?, 0, 0)",
    );
    line.run('l1', 'buy', 1, 'item', 'pre', null);
    line.run('l2', 'buy', 2, 'item', 'own', null);
    line.run('l3', 'buy', 3, 'parts', null, 'Couplers');
    line.run('l4', 'sell', 1, 'item', 'pre', null);
    // A row pointing at the rebuilt table (CLAUDE.md: test rebuilds with references).
    sql
      .prepare(
        "insert into payments (id, collection_id, order_id, order_line_id, kind, paid_on, amount_minor, currency, created_at) values ('pay1', 'c1', 'buy', 'l1', 'deposit', '2026-12-01', 935, 'USD', 0)",
      )
      .run();
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(sql.pragma('foreign_key_check')).toEqual([]);
    expect(sql.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(sql.prepare("select order_line_id as l from payments where id = 'pay1'").get()).toEqual({ l: 'l1' });
    expect(sql.prepare('select id, ships_later as s from order_lines order by id').all()).toEqual([
      { id: 'l1', s: 1 },
      { id: 'l2', s: 0 },
      { id: 'l3', s: 0 },
      { id: 'l4', s: 0 },
    ]);
  });

  it('sets every order to spread shipping evenly (0043, data-model §13 2026-12-18)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0043_order_split_rules');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Trains', 'USD', 0, 0)",
      )
      .run();
    const order = sql.prepare(
      "insert into orders (id, collection_id, created_at, updated_at, direction, ordered_on, currency, allocation_method) values (?, 'c1', 0, 0, 'purchase', '2026-12-01', 'USD', ?)",
    );
    order.run('o1', 'by_price');
    order.run('o2', 'even');
    runMigrations(db, { backupDir: join(dir, 'backups') });
    // A changed order gets a new version, so a form opened before the upgrade can't save it back.
    expect(sql.prepare('select id, allocation_method as m, version as v from orders order by id').all()).toEqual([
      { id: 'o1', m: 'even', v: 2 },
      { id: 'o2', m: 'even', v: 1 },
    ]);
  });

  it('copies a length sub-type into Length (scale ft) only where it is empty (0042, data-model §13 2026-12-17)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0042_fill_car_length');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Trains', 'USD', 0, 0)",
      )
      .run();
    const type = sql.prepare(
      "insert into reference_values (id, collection_id, created_at, updated_at, name, name_norm, aliases, list_key, global_key, attributes) values (?, 'c1', 0, 0, ?, ?, '[]', 'car_type', ?, '{}')",
    );
    type.run('t40', "40' boxcar", '40 boxcar', 'car_type:boxcar-40');
    type.run('tmill', "52' mill gondola", '52 mill gondola', 'car_type:gondola-52-mill');
    type.run('tplug', 'Plug door boxcar', 'plug door boxcar', 'car_type:boxcar-plug-door');
    type.run('tmine', "50' reefer", '50 reefer', null);
    // A seed entry you edited is yours (Codex review of cc8fc76): no length from its old name.
    type.run('t60', '60ft auto parts boxcar', '60ft auto parts boxcar', 'car_type:boxcar-60');
    sql.prepare("update reference_values set user_modified = 1 where id = 't60'").run();
    const item = sql.prepare(
      "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, tracking_mode, custom_fields) values (?, 'c1', 0, 0, 'rolling_stock', 'owned', 0, 'unit', '{}')",
    );
    const eq = sql.prepare('insert into item_equipment (item_id, car_type_id, length_scale_ft) values (?, ?, ?)');
    for (const [id, typeId, length] of [
      ['empty40', 't40', null],
      ['typed40', 't40', 41.5],
      ['mill', 'tmill', null],
      ['plug', 'tplug', null],
      ['mine', 'tmine', null],
      ['edited', 't60', null],
    ] as const) {
      item.run(id);
      eq.run(id, typeId, length);
    }
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(sql.prepare('select item_id as i, length_scale_ft as l from item_equipment order by item_id').all()).toEqual(
      [
        { i: 'edited', l: null },
        { i: 'empty40', l: 40 },
        { i: 'mill', l: 52 },
        { i: 'mine', l: null },
        { i: 'plug', l: null },
        { i: 'typed40', l: 41.5 },
      ],
    );
  });

  it('marks every existing order line as not adding track, keeping what points at it (0032, data-model §13 2026-12-11)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0032_order_lines_adds_track');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Trains', 'USD', 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, tracking_mode, custom_fields) values ('lot', 'c1', 0, 0, 'track', 'owned', 0, 'lot', '{}')",
      )
      .run();
    sql
      .prepare(
        "insert into orders (id, collection_id, created_at, updated_at, ordered_on, status, currency) values ('o1', 'c1', 0, 0, '2024-09-13', 'complete', 'USD')",
      )
      .run();
    sql
      .prepare(
        "insert into order_lines (id, collection_id, order_id, line_no, kind, item_id, quantity, created_at, updated_at) values ('ol1', 'c1', 'o1', 1, 'item', 'lot', 2, 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into payments (id, collection_id, order_id, order_line_id, kind, paid_on, amount_minor, currency, created_at) values ('p1', 'c1', 'o1', 'ol1', 'deposit', '2024-09-13', 100, 'USD', 0)",
      )
      .run();
    sql
      .prepare(
        "insert into track_movements (id, collection_id, item_id, occurred_on, to_bucket, pieces, reason, order_line_id, created_at) values ('m1', 'c1', 'lot', '2024-09-13', 'sealed', 8, 'purchase', 'ol1', 0)",
      )
      .run();
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(sql.prepare('select adds_track as a, quantity as q from order_lines').all()).toEqual([{ a: 0, q: 2 }]);
    expect(sql.prepare('select order_line_id as l from payments').get()).toEqual({ l: 'ol1' });
    expect(sql.prepare('select order_line_id as l from track_movements').get()).toEqual({ l: 'ol1' });
    // A line made after the upgrade adds its track.
    sql
      .prepare(
        "insert into order_lines (id, collection_id, order_id, line_no, kind, item_id, created_at, updated_at) values ('ol2', 'c1', 'o1', 2, 'item', 'lot', 0, 0)",
      )
      .run();
    expect(sql.prepare("select adds_track as a from order_lines where id = 'ol2'").get()).toEqual({ a: 1 });
  });

  it('adds arrives_loose to order lines, 0 for every one, keeping what points at them (0033, data-model §13 2026-12-11)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0033_order_lines_arrives_loose');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Trains', 'USD', 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into orders (id, collection_id, created_at, updated_at, ordered_on, status, currency) values ('o1', 'c1', 0, 0, '2024-09-13', 'complete', 'USD')",
      )
      .run();
    sql
      .prepare(
        "insert into order_lines (id, collection_id, order_id, line_no, kind, description, adds_track, created_at, updated_at) values ('ol1', 'c1', 'o1', 1, 'expense', 'Shipping', 1, 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into payments (id, collection_id, order_id, order_line_id, kind, paid_on, amount_minor, currency, created_at) values ('p1', 'c1', 'o1', 'ol1', 'deposit', '2024-09-13', 100, 'USD', 0)",
      )
      .run();
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(sql.prepare('select adds_track as a, arrives_loose as l from order_lines').all()).toEqual([{ a: 1, l: 0 }]);
    expect(sql.prepare('select order_line_id as l from payments').get()).toEqual({ l: 'ol1' });
  });

  it('adds the catalog send state to products, none for every one, keeping what points at them (0034, data-model §13 2026-12-11)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0034_catalog_send_state');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Trains', 'USD', 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into products (id, collection_id, created_at, updated_at, category, name, attributes, local_overrides, source, community_id) values ('p1', 'c1', 0, 0, 'rolling_stock', 'Boxcar', '{}', '[\"roadNumber\"]', 'community', 'cat-1'), ('p2', 'c1', 0, 0, 'rolling_stock', 'Pack', '{}', '[]', 'local', null)",
      )
      .run();
    sql
      .prepare(
        "insert into product_contents (id, collection_id, parent_product_id, child_product_id) values ('pc1', 'c1', 'p2', 'p1')",
      )
      .run();
    sql
      .prepare(
        "insert into product_identifiers (id, collection_id, product_id, kind, value, value_norm, created_at) values ('pi1', 'c1', 'p1', 'upc', '123', '123', 0)",
      )
      .run();
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(
      sql
        .prepare(
          'select id, source, local_overrides as o, catalog_send_state as s, catalog_sent as sent, catalog_lookup as l, community_facts as f from products order by id',
        )
        .all(),
    ).toEqual([
      { id: 'p1', source: 'community', o: '["roadNumber"]', s: 'none', sent: null, l: null, f: null },
      { id: 'p2', source: 'local', o: '[]', s: 'none', sent: null, l: null, f: null },
    ]);
    expect(sql.prepare('select child_product_id as c from product_contents').get()).toEqual({ c: 'p1' });
    expect(sql.prepare('select product_id as p from product_identifiers').get()).toEqual({ p: 'p1' });
    expect(() => sql.prepare("update products set catalog_send_state = 'maybe' where id = 'p1'").run()).toThrow(
      /CHECK/,
    );
    sql
      .prepare(
        "insert into catalog_dismissed_corrections (id, collection_id, product_id, field, value, created_at) values ('d1', 'c1', 'p1', 'roadNumber', '\"1243\"', 0)",
      )
      .run();
    expect(() =>
      sql
        .prepare(
          "insert into catalog_dismissed_corrections (id, collection_id, product_id, field, value, created_at) values ('d2', 'c1', 'p1', 'roadNumber', '\"1243\"', 0)",
        )
        .run(),
    ).toThrow(/UNIQUE/);
  });

  it('adds scenery, vehicle and figure, and offers accessory makers for them (0025, data-model §13 2026-12-09)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0025_layout_categories');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Trains', 'USD', 0, 0)",
      )
      .run();
    const maker = sql.prepare(
      "insert into manufacturers (id, collection_id, created_at, updated_at, name, name_norm, aliases, categories, origin, user_modified) values (?, 'c1', 0, 0, ?, ?, '[]', ?, ?, ?)",
    );
    maker.run('m-user', 'Noch', 'noch', '["structure","accessory"]', 'user', 0);
    maker.run('m-edited', 'Kadee', 'kadee', '["accessory"]', 'seed', 1);
    maker.run('m-seed', 'Busch', 'busch', '["accessory"]', 'seed', 0);
    maker.run('m-none', 'Atlas', 'atlas', '["locomotive"]', 'user', 0);
    maker.run('m-all', 'Anyone', 'anyone', null, 'user', 0);
    maker.run('m-partial', 'Preiser', 'preiser', '["figure","accessory"]', 'user', 0);
    sql
      .prepare(
        "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, custom_fields) values ('i1', 'c1', 0, 0, 'accessory', 'owned', 0, '{}')",
      )
      .run();
    expect(() =>
      sql
        .prepare(
          "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, custom_fields) values ('i0', 'c1', 0, 0, 'scenery', 'owned', 0, '{}')",
        )
        .run(),
    ).toThrow(/CHECK/);

    runMigrations(db, { backupDir: join(dir, 'backups') });
    const tags = (id: string) =>
      sql.prepare('select categories, version from manufacturers where id = ?').get(id) as {
        categories: string | null;
        version: number;
      };
    // One statement per new category, so the version moves once for each tag added.
    expect(tags('m-user')).toEqual({
      categories: '["structure","accessory","scenery","vehicle","figure"]',
      version: 4,
    });
    expect(tags('m-edited')).toEqual({ categories: '["accessory","scenery","vehicle","figure"]', version: 4 });
    expect(tags('m-seed')).toEqual({ categories: '["accessory"]', version: 1 }); // the seed decides
    expect(tags('m-none')).toEqual({ categories: '["locomotive"]', version: 1 });
    expect(tags('m-all')).toEqual({ categories: null, version: 1 });
    expect(tags('m-partial')).toEqual({ categories: '["figure","accessory","scenery","vehicle"]', version: 3 });
    // Existing items keep their category; new ones (and products) can be scenery.
    expect(sql.prepare("select category from items where id = 'i1'").get()).toEqual({ category: 'accessory' });
    sql
      .prepare(
        "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, custom_fields) values ('i2', 'c1', 0, 0, 'figure', 'owned', 0, '{}')",
      )
      .run();
    sql
      .prepare(
        "insert into products (id, collection_id, created_at, updated_at, category, name, attributes, local_overrides) values ('p1', 'c1', 0, 0, 'vehicle', 'Pickup', '{}', '[]')",
      )
      .run();
    expect(() => sql.prepare("update items set category = 'meadow' where id = 'i2'").run()).toThrow(/CHECK/);
  });

  it('migrates a new database without a backup, then has nothing pending', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    const first = runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(first.applied).toBeGreaterThanOrEqual(2);
    expect(first.backupPath).toBeNull();
    expect(pendingMigrations(db)).toBe(0);
    expect(runMigrations(db, { backupDir: join(dir, 'backups') })).toEqual({ applied: 0, backupPath: null });
  });

  it('keeps refusing to start on broken references, not just right after migrating (L2 review E1)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    runMigrations(db, { backupDir: join(dir, 'backups') });
    // What a bad migration could leave behind: an item in a collection that isn't there.
    const sql = db.$client;
    sql.pragma('foreign_keys = OFF');
    sql
      .prepare(
        "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, custom_fields) values ('i1', 'gone', 0, 0, 'locomotive', 'owned', 0, '{}')",
      )
      .run();
    sql.pragma('foreign_keys = ON');
    expect(() => runMigrations(db, { backupDir: join(dir, 'backups') })).toThrow(/broken reference/);
  });

  it('refuses a database a newer build has migrated, even with the same number of migrations (Codex #12)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    runMigrations(db, { backupDir: join(dir, 'backups') });
    const sql = db.$client;
    // A newer build's migration replaces nothing here but is newer than all of ours; drop
    // one old record too, so a count alone would call it up to date.
    sql.prepare('delete from __drizzle_migrations where id = (select min(id) from __drizzle_migrations)').run();
    sql.prepare('insert into __drizzle_migrations (hash, created_at) values (?, ?)').run('future', Date.now() + 1e10);
    expect(pendingMigrations(db)).toBeLessThan(0);
    expect(() => runMigrations(db, { backupDir: join(dir, 'backups') })).toThrow(NewerDatabaseError);
    expect(existsSync(join(dir, 'backups'))).toBe(false);
  });

  it("also refuses a recorded migration this build doesn't have, even an older one", () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    runMigrations(db, { backupDir: join(dir, 'backups') });
    db.$client.prepare('insert into __drizzle_migrations (hash, created_at) values (?, ?)').run('branch', 1);
    expect(pendingMigrations(db)).toBe(-1);
    expect(() => runMigrations(db, { backupDir: join(dir, 'backups') })).toThrow(NewerDatabaseError);
  });

  it('runs in WAL mode on a file database', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    expect(db.$client.pragma('journal_mode', { simple: true })).toBe('wal');
  });

  it('backs up an existing database before applying pending migrations', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db);
    db.$client
      .prepare(
        "insert into users (id, display_name, is_instance_admin, created_at, updated_at) values ('u1', 'Test User', 0, 0, 0)",
      )
      .run();

    const result = runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(result.applied).toBe(1);
    const backupPath = result.backupPath;
    if (backupPath === null) throw new Error('expected a backup to be written');
    expect(existsSync(backupPath)).toBe(true);

    // The backup is the state *before* the migration, with the data intact.
    const backup = openTracked(backupPath);
    expect(pendingMigrations(backup)).toBe(1);
    expect(backup.$client.prepare('select display_name from users').get()).toEqual({ display_name: 'Test User' });
    expect(pendingMigrations(db)).toBe(0);
  });

  it('refuses to migrate an existing database without a backup directory', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db);
    expect(() => runMigrations(db, { backupDir: null })).toThrow(/without a backup/);
  });
});

describe('0017: track pieces from a set get a real flag (L2 review B5)', () => {
  it('rebuilds track_movements, keeps rows pointing at it, and sets from_set from the old note', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0017_track_from_set');
    const sql = db.$client;
    const now = Date.now();
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'T', 'USD', ?, ?)",
      )
      .run(now, now);
    sql
      .prepare(
        "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, custom_fields, tracking_mode) values ('i1', 'c1', ?, ?, 'track', 'owned', ?, '{}', 'lot')",
      )
      .run(now, now, now);
    const move = sql.prepare(
      "insert into track_movements (id, collection_id, item_id, occurred_on, to_bucket, pieces, reason, note, created_at) values (?, 'c1', 'i1', '2026-01-01', 'loose', 4, 'purchase', ?, ?)",
    );
    move.run('t1', 'From set: Starter set', now);
    move.run('t2', 'Bought at the show', now);
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(sql.prepare('select id, from_set as f from track_movements order by id').all()).toEqual([
      { id: 't1', f: 1 },
      { id: 't2', f: 0 },
    ]);
    expect(sql.pragma('foreign_key_check')).toEqual([]);
  });
});

describe('0019: demo sandbox pool', () => {
  it('marks sandboxes that existed before the pool as claimed, so none is handed to another visitor', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0019_demo_pool');
    const sql = db.$client;
    sql
      .prepare(
        "insert into users (id, display_name, is_instance_admin, created_at, updated_at) values ('u1', 'Visitor', 0, 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'Demo', 'USD', 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into demo_sandboxes (id, user_id, collection_id, created_at, expires_at) values ('d1', 'u1', 'c1', 1234, 9999)",
      )
      .run();
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(sql.prepare('select claimed_at as c, expires_at as e from demo_sandboxes').get()).toEqual({
      c: 1234,
      e: 9999,
    });
  });
});

describe('0020: a payment can be for one order line', () => {
  it('keeps existing payments, for the whole order', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0020_payment_line');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'T', 'USD', 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into orders (id, collection_id, direction, ordered_on, status, currency, allocation_method, created_at, updated_at) values ('o1', 'c1', 'purchase', '2026-01-01', 'open', 'USD', 'even', 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into payments (id, collection_id, order_id, kind, paid_on, amount_minor, currency, created_at) values ('p1', 'c1', 'o1', 'deposit', '2026-01-01', 5000, 'USD', 0)",
      )
      .run();
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(sql.prepare('select amount_minor as a, order_line_id as l from payments').get()).toEqual({
      a: 5000,
      l: null,
    });
    expect(sql.pragma('foreign_key_check')).toEqual([]);
  });
});

describe('0023: top-level location names are unique (Codex review #44)', () => {
  it('renames earlier duplicates instead of failing, and refuses new ones', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0023_root_location_names');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'T', 'USD', 0, 0)",
      )
      .run();
    const add = sql.prepare(
      "insert into locations (id, collection_id, created_at, updated_at, name, name_norm, aliases, kind, parent_id) values (?, 'c1', ?, 0, ?, ?, '[]', 'room', ?)",
    );
    add.run('l1', 1, 'Shelf', 'shelf', null);
    add.run('l2', 2, 'shelf', 'shelf', null);
    add.run('l3', 3, 'SHELF', 'shelf', null);
    add.run('l4', 4, 'Shelf', 'shelf', 'l1'); // under another location: not a duplicate
    // A name the rename could have picked is already taken (Codex review of eb42526).
    add.run('l6', 6, 'Shelf (duplicate 2)', 'shelfduplicate2', null);
    // Even the id-based name: the renamed row gets random letters, the typed one is kept (Codex review of 7c65c2e).
    add.run('l7', 0, 'Shelf (duplicate l3)', 'shelfduplicatel3', null);
    runMigrations(db, { backupDir: join(dir, 'backups') });
    const names = sql.prepare('select id, name, name_norm as n from locations order by id').all();
    expect(names).toEqual([
      { id: 'l1', name: 'Shelf', n: 'shelf' },
      { id: 'l2', name: 'shelf (duplicate l2)', n: 'shelfduplicatel2' },
      {
        id: 'l3',
        name: expect.stringMatching(/^SHELF \(duplicate l3\) [0-9a-f]{12}$/),
        n: expect.stringMatching(/^shelfduplicatel3[0-9a-f]{12}$/),
      },
      { id: 'l4', name: 'Shelf', n: 'shelf' },
      { id: 'l6', name: 'Shelf (duplicate 2)', n: 'shelfduplicate2' },
      { id: 'l7', name: 'Shelf (duplicate l3)', n: 'shelfduplicatel3' },
    ]);
    expect(() => add.run('l5', 5, 'Shelf', 'shelf', null)).toThrow(/UNIQUE/);
    expect(sql.prepare("select name from sqlite_master where name = 'payments_order_line_idx'").get()).toBeTruthy();
  });
});

describe('pre-migration backups (L2 review E6)', () => {
  it('keeps the newest five', () => {
    const dir = tempDir();
    const names = Array.from({ length: 7 }, (_, i) => `pre-migration-00${10 + i}-2026-11-30T10-00-0${i}-000Z.sqlite`);
    for (const n of [...names, 'scheduled-2026-11-30.zip']) writeFileSync(join(dir, n), 'x');
    expect(prunePreMigrationBackups(dir)).toEqual(names.slice(0, 2));
    expect(readdirSync(dir).sort()).toEqual([...names.slice(2), 'scheduled-2026-11-30.zip'].sort());
  });
});

describe('0029: a suggested date can be marked replaced', () => {
  it('keeps existing suggestions and their resolutions, and takes the new one (data-model §13 2026-12-09)', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0029_natural_quasar');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'T', 'USD', 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into items (id, collection_id, created_at, updated_at, category, status, status_changed_at, custom_fields) values ('i1', 'c1', 0, 0, 'locomotive', 'preordered', 0, '{}')",
      )
      .run();
    sql
      .prepare(
        "insert into eta_suggestions (id, collection_id, item_id, eta_on, eta_precision, created_at, resolved_at, resolution) values ('s1', 'c1', 'i1', '2027-07-01', 'quarter', 0, 1, 'dismissed'), ('s2', 'c1', 'i1', '2027-10-01', 'quarter', 2, null, null)",
      )
      .run();
    expect(() => sql.prepare("update eta_suggestions set resolution = 'replaced' where id = 's2'").run()).toThrow();
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(sql.prepare('select id, resolution from eta_suggestions order by id').all()).toEqual([
      { id: 's1', resolution: 'dismissed' },
      { id: 's2', resolution: null },
    ]);
    sql.prepare("update eta_suggestions set resolution = 'replaced', resolved_at = 3 where id = 's2'").run();
    expect(() => sql.prepare("update eta_suggestions set resolution = 'lost' where id = 's2'").run()).toThrow();
    expect(sql.pragma('foreign_key_check')).toEqual([]);
  });
});

describe('0047: a payment can be left out of Spending', () => {
  it('keeps existing payments, counted in Spending', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0047_confused_lionheart');
    const sql = db.$client;
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'T', 'USD', 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into orders (id, collection_id, direction, ordered_on, status, currency, allocation_method, created_at, updated_at) values ('o1', 'c1', 'purchase', '2026-01-01', 'open', 'USD', 'even', 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into payments (id, collection_id, order_id, kind, paid_on, amount_minor, currency, created_at) values ('p1', 'c1', 'o1', 'deposit', '2026-01-01', 5000, 'USD', 0)",
      )
      .run();
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(sql.prepare('select amount_minor as a, left_out_of_spending as g from payments').get()).toEqual({
      a: 5000,
      g: 0,
    });
    expect(sql.pragma('foreign_key_check')).toEqual([]);
  });
});

describe('0049: a service can carry a cost, and a job can leave out a tag', () => {
  it('keeps existing jobs and records, with no cost', () => {
    const dir = tempDir();
    const db = openTracked(join(dir, 'railtally.sqlite'));
    migrateAllButNewest(db, '0049_absurd_maelstrom');
    const sql = db.$client;
    sql.pragma('foreign_keys = OFF');
    sql
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('c1', 'T', 'USD', 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into service_jobs (id, collection_id, name, name_norm, interval_months, category, starts_on, created_at, updated_at) values ('j1', 'c1', 'Oil', 'oil', 6, 'locomotive', '2026-01-01', 0, 0)",
      )
      .run();
    sql
      .prepare(
        "insert into service_records (id, collection_id, item_id, job_id, label, done_on, group_id, created_at, updated_at) values ('r1', 'c1', 'i1', 'j1', 'Oil', '2026-02-01', 'g1', 0, 0)",
      )
      .run();
    // The rows above point at an item that goes in last.
    sql
      .prepare(
        "insert into items (id, collection_id, category, role, status, status_changed_at, custom_fields, created_at, updated_at) values ('i1', 'c1', 'locomotive', 'normal', 'owned', 0, '{}', 0, 0)",
      )
      .run();
    sql.pragma('foreign_keys = ON');
    runMigrations(db, { backupDir: join(dir, 'backups') });
    expect(
      sql.prepare('select label, group_id as g, cost_minor as c, cost_currency as cur from service_records').all(),
    ).toEqual([{ label: 'Oil', g: 'g1', c: null, cur: null }]);
    expect(sql.prepare('select exclude_tag_id as x from service_jobs').get()).toEqual({ x: null });
    expect(sql.pragma('foreign_key_check')).toEqual([]);
  });
});
