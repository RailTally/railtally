// Catalog database migrations (docs/community-catalog.md §5): an older file moves forward
// without losing rows or breaking references.

import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { MIGRATIONS, openCatalog } from '../src/db.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('catalog migration 3: scenery, vehicle and figure categories (data-model §13 2026-12-09)', () => {
  it('rebuilds products and set contents with the wider category list, keeping rows and references', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-catalog-migrate-'));
    dirs.push(dir);
    const path = join(dir, 'catalog.sqlite');

    // A database as 0.6 left it: migrations 1-2, with no scenery in the category CHECKs.
    const old = new Database(path);
    const oldSql = (MIGRATIONS[0] as string)
      .replaceAll("'scenery', ", '')
      .replaceAll("'vehicle', ", '')
      .replaceAll("'figure', ", '');
    expect(oldSql).not.toMatch(/scenery|vehicle|figure/);
    old.exec(oldSql);
    old.exec(MIGRATIONS[1] as string);
    old.pragma('user_version = 2');
    old.pragma('foreign_keys = ON');
    old
      .prepare(
        "INSERT INTO uploads (id, manufacturer_key, uploaded_by, file_name, licence, permission, created_at) VALUES ('u1', 'mfr:noch', 'ben', 'noch.csv', 'CC-BY-4.0', 'email', 1)",
      )
      .run();
    const product = old.prepare(
      "INSERT INTO products (id, category, manufacturer_key, catalog_number, catalog_number_norm, name, source, licence, upload_id, replaced_by, status, created_at, updated_at) VALUES (?, ?, 'mfr:noch', ?, ?, ?, 'manufacturer', 'CC-BY-4.0', 'u1', ?, ?, 1, 2)",
    );
    product.run('p1', 'accessory', '07112', '07112', 'Tree set', null, 'published');
    product.run('p0', 'accessory', '07112a', '07112a', 'Tree set (duplicate)', 'p1', 'withdrawn');
    old
      .prepare(
        "INSERT INTO product_identifiers (id, product_id, kind, value, value_norm) VALUES ('b1', 'p1', 'ean', '4003949071127', '4003949071127')",
      )
      .run();
    old
      .prepare(
        "INSERT INTO product_contents (id, parent_id, child_id, category, name, quantity) VALUES ('c1', 'p1', NULL, 'accessory', 'Oak', 3)",
      )
      .run();
    expect(() =>
      old
        .prepare(
          "INSERT INTO products (id, category, manufacturer_key, catalog_number, catalog_number_norm, name, source, created_at, updated_at) VALUES ('px', 'scenery', 'mfr:noch', '1', '1', 'x', 'manufacturer', 1, 1)",
        )
        .run(),
    ).toThrow(/CHECK/);
    old.close();

    // Never migrated without a backup (CLAUDE.md rule 10; adversarial review 2026-12-09 #12).
    expect(() => openCatalog(path)).toThrow(/backup folder/);
    const backups = join(dir, 'backups');
    const db = openCatalog(path, { backupDir: backups });
    const copies = readdirSync(backups);
    expect(copies).toEqual([expect.stringMatching(/^pre-migration-v2-.*\.sqlite$/)]);
    const copy = new Database(join(backups, copies[0] as string), { readonly: true });
    expect(copy.pragma('user_version', { simple: true })).toBe(2);
    expect(copy.prepare('SELECT count(*) AS n FROM products').get()).toEqual({ n: 2 });
    copy.close();
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.prepare('SELECT id, category, replaced_by, upload_id, licence FROM products ORDER BY id').all()).toEqual([
      { id: 'p0', category: 'accessory', replaced_by: 'p1', upload_id: 'u1', licence: 'CC-BY-4.0' },
      { id: 'p1', category: 'accessory', replaced_by: null, upload_id: 'u1', licence: 'CC-BY-4.0' },
    ]);
    expect(db.prepare('SELECT product_id FROM product_identifiers').get()).toEqual({ product_id: 'p1' });
    expect(db.prepare('SELECT parent_id, quantity FROM product_contents').get()).toEqual({
      parent_id: 'p1',
      quantity: 3,
    });
    const indexes = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        'products_natural_uq',
        'products_catalog_idx',
        'products_scale_idx',
        'products_updated_idx',
        'product_contents_parent_idx',
      ]),
    );

    // Scenery is allowed now; references and the other checks still hold.
    db.prepare("UPDATE products SET category = 'scenery' WHERE id = 'p1'").run();
    db.prepare("UPDATE product_contents SET category = 'figure' WHERE id = 'c1'").run();
    db.prepare("UPDATE products SET category = 'vehicle' WHERE id = 'p0'").run();
    expect(() => db.prepare("UPDATE products SET category = 'meadow' WHERE id = 'p1'").run()).toThrow(/CHECK/);
    expect(() => db.prepare("UPDATE product_contents SET parent_id = 'missing' WHERE id = 'c1'").run()).toThrow(
      /FOREIGN KEY/,
    );
    expect(() =>
      db
        .prepare(
          "INSERT INTO products (id, category, manufacturer_key, catalog_number, catalog_number_norm, name, source, created_at, updated_at) VALUES ('p2', 'scenery', 'mfr:noch', '07112', '07112', 'Same number', 'manufacturer', 1, 1)",
        )
        .run(),
    ).toThrow(/UNIQUE/);
    db.close();

    // Opening again changes nothing.
    // Nothing to migrate: no backup folder needed, no second copy.
    const again = openCatalog(path);
    expect(readdirSync(backups)).toHaveLength(1);
    expect(again.prepare('SELECT count(*) AS n FROM products').get()).toEqual({ n: 2 });
    again.close();
  });
});
