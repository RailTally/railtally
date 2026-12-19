// The catalog's own database (docs/community-catalog.md §5): one SQLite file, separate from
// any RailTally install. Plain SQL with a forward-only migration list (PRAGMA user_version), so
// the schema reads top to bottom here. Never edit a migration that has shipped; add a new one.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { CATEGORIES } from '@railtally/shared';
import Database from 'better-sqlite3';
import { uuidv7 } from 'uuidv7';

export type CatalogDb = Database.Database;

export const newId = (): string => uuidv7();

export const LICENCES = ['CC0-1.0', 'CC-BY-4.0', 'ODbL-1.0'] as const;
export type Licence = (typeof LICENCES)[number];
export const IDENTIFIER_KINDS = ['upc', 'ean', 'jan', 'mfr_sku'] as const;

const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

// Column lists for table rebuilds (migration 3), named so a copy never depends on column order.
const PRODUCT_COLUMNS = [
  'id',
  'revision',
  'status',
  'replaced_by',
  'category',
  'manufacturer_key',
  'product_line_key',
  'catalog_number',
  'catalog_number_norm',
  'scale_key',
  'name',
  'road_name_key',
  'road_number',
  'road_number_norm',
  'reporting_mark',
  'paint_scheme',
  'car_type_key',
  'prototype_model_key',
  'track_system_key',
  'pieces_per_pack',
  'is_kit',
  'discontinued',
  'attributes',
  'releases',
  'source',
  'licence',
  'credit',
  'upload_id',
  'search_norm',
  'created_at',
  'updated_at',
].join(', ');
const CONTENT_COLUMNS = 'id, parent_id, child_id, category, name, road_name_key, road_number, quantity';

/** Exported for the migration test only. */
export const MIGRATIONS: string[] = [
  // 1: products, barcodes, set contents, uploads, audit log (phase 1).
  `
  CREATE TABLE uploads (
    id TEXT PRIMARY KEY,
    manufacturer_key TEXT NOT NULL,
    uploaded_by TEXT NOT NULL,
    file_name TEXT NOT NULL,
    licence TEXT NOT NULL CHECK (licence IN (${list(LICENCES)})),
    credit TEXT,
    permission TEXT NOT NULL,
    counts TEXT NOT NULL DEFAULT '{}',
    applied_at INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE products (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'needs_reference', 'withdrawn')),
    replaced_by TEXT REFERENCES products(id),
    category TEXT NOT NULL CHECK (category IN (${list(CATEGORIES)})),
    manufacturer_key TEXT NOT NULL,
    product_line_key TEXT,
    catalog_number TEXT NOT NULL,
    catalog_number_norm TEXT NOT NULL,
    scale_key TEXT,
    name TEXT NOT NULL,
    road_name_key TEXT,
    road_number TEXT,
    road_number_norm TEXT NOT NULL DEFAULT '',
    reporting_mark TEXT,
    paint_scheme TEXT,
    car_type_key TEXT,
    prototype_model_key TEXT,
    track_system_key TEXT,
    pieces_per_pack INTEGER NOT NULL DEFAULT 1 CHECK (pieces_per_pack >= 1),
    is_kit INTEGER NOT NULL DEFAULT 0 CHECK (is_kit IN (0, 1)),
    discontinued INTEGER NOT NULL DEFAULT 0 CHECK (discontinued IN (0, 1)),
    attributes TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(attributes)),
    releases TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(releases)),
    source TEXT NOT NULL CHECK (source IN ('manufacturer', 'community')),
    licence TEXT NOT NULL DEFAULT 'CC0-1.0' CHECK (licence IN (${list(LICENCES)})),
    credit TEXT,
    upload_id TEXT REFERENCES uploads(id),
    -- Normalized words for text search (name, road name and number, catalog number, paint).
    search_norm TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX products_natural_uq
    ON products (manufacturer_key, catalog_number_norm, road_number_norm) WHERE status <> 'withdrawn';
  CREATE INDEX products_catalog_idx ON products (catalog_number_norm);
  CREATE INDEX products_scale_idx ON products (scale_key);
  CREATE INDEX products_updated_idx ON products (updated_at);

  CREATE TABLE product_identifiers (
    id TEXT PRIMARY KEY,
    product_id TEXT NOT NULL REFERENCES products(id),
    kind TEXT NOT NULL CHECK (kind IN (${list(IDENTIFIER_KINDS)})),
    value TEXT NOT NULL,
    value_norm TEXT NOT NULL
  );
  CREATE INDEX product_identifiers_value_idx ON product_identifiers (value_norm);
  CREATE INDEX product_identifiers_product_idx ON product_identifiers (product_id);

  CREATE TABLE product_contents (
    id TEXT PRIMARY KEY,
    parent_id TEXT NOT NULL REFERENCES products(id),
    child_id TEXT REFERENCES products(id),
    category TEXT CHECK (category IS NULL OR category IN (${list(CATEGORIES)})),
    name TEXT,
    road_name_key TEXT,
    road_number TEXT,
    quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1)
  );
  CREATE INDEX product_contents_parent_idx ON product_contents (parent_id);

  CREATE TABLE audit_log (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT,
    detail TEXT NOT NULL DEFAULT '{}'
  );
  `,
  // 2: staff accounts and sessions (phase 1.5, the admin web interface).
  `
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE,
    email TEXT UNIQUE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('maintainer', 'moderator', 'contributor')),
    password_hash TEXT,
    approved_count INTEGER NOT NULL DEFAULT 0,
    disabled_at INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    token_hash TEXT NOT NULL UNIQUE,
    csrf TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_account_idx ON sessions (account_id);
  `,
  // 3: the Scenery category (data-model §13 2026-12-09). SQLite can't change a CHECK, so the two
  // tables with a category column are rebuilt: create the new table, copy, drop, rename, and
  // put the indexes back. migrate() turns foreign keys off around it and checks them after.
  `
  CREATE TABLE products_new (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'needs_reference', 'withdrawn')),
    replaced_by TEXT REFERENCES products(id),
    category TEXT NOT NULL CHECK (category IN (${list(CATEGORIES)})),
    manufacturer_key TEXT NOT NULL,
    product_line_key TEXT,
    catalog_number TEXT NOT NULL,
    catalog_number_norm TEXT NOT NULL,
    scale_key TEXT,
    name TEXT NOT NULL,
    road_name_key TEXT,
    road_number TEXT,
    road_number_norm TEXT NOT NULL DEFAULT '',
    reporting_mark TEXT,
    paint_scheme TEXT,
    car_type_key TEXT,
    prototype_model_key TEXT,
    track_system_key TEXT,
    pieces_per_pack INTEGER NOT NULL DEFAULT 1 CHECK (pieces_per_pack >= 1),
    is_kit INTEGER NOT NULL DEFAULT 0 CHECK (is_kit IN (0, 1)),
    discontinued INTEGER NOT NULL DEFAULT 0 CHECK (discontinued IN (0, 1)),
    attributes TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(attributes)),
    releases TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(releases)),
    source TEXT NOT NULL CHECK (source IN ('manufacturer', 'community')),
    licence TEXT NOT NULL DEFAULT 'CC0-1.0' CHECK (licence IN (${list(LICENCES)})),
    credit TEXT,
    upload_id TEXT REFERENCES uploads(id),
    search_norm TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  INSERT INTO products_new (${PRODUCT_COLUMNS}) SELECT ${PRODUCT_COLUMNS} FROM products;
  DROP TABLE products;
  ALTER TABLE products_new RENAME TO products;
  CREATE UNIQUE INDEX products_natural_uq
    ON products (manufacturer_key, catalog_number_norm, road_number_norm) WHERE status <> 'withdrawn';
  CREATE INDEX products_catalog_idx ON products (catalog_number_norm);
  CREATE INDEX products_scale_idx ON products (scale_key);
  CREATE INDEX products_updated_idx ON products (updated_at);

  CREATE TABLE product_contents_new (
    id TEXT PRIMARY KEY,
    parent_id TEXT NOT NULL REFERENCES products(id),
    child_id TEXT REFERENCES products(id),
    category TEXT CHECK (category IS NULL OR category IN (${list(CATEGORIES)})),
    name TEXT,
    road_name_key TEXT,
    road_number TEXT,
    quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1)
  );
  INSERT INTO product_contents_new (${CONTENT_COLUMNS}) SELECT ${CONTENT_COLUMNS} FROM product_contents;
  DROP TABLE product_contents;
  ALTER TABLE product_contents_new RENAME TO product_contents;
  CREATE INDEX product_contents_parent_idx ON product_contents (parent_id);
  `,
  // 4: packs are found by the pieces they hold, when a piece changes (data-model §13 2026-12-11,
  // T7; Codex review of e01f8c0).
  `
  CREATE INDEX product_contents_child_idx ON product_contents (child_id);
  `,
  // 5: sending from RailTally (docs/community-catalog.md §5, §6.2, §6.4; decided 2026-12-11).
  // Submit keys (one per install that chose to send; only the hash is kept), the submissions
  // waiting for review, and staff tokens for programs (Home Assistant's waiting count).
  `
  CREATE TABLE submitter_keys (
    id TEXT PRIMARY KEY,
    key_hash TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    agreed_cc0_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    approved_count INTEGER NOT NULL DEFAULT 0,
    rejected_count INTEGER NOT NULL DEFAULT 0,
    blocked_at INTEGER,
    blocked_note TEXT
  );

  -- One row per send that was stored: a retry with the same send id gets the same answer.
  CREATE TABLE submission_batches (
    id TEXT PRIMARY KEY,
    submitter_key_id TEXT NOT NULL REFERENCES submitter_keys(id),
    send_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    result TEXT NOT NULL CHECK (json_valid(result)),
    created_at INTEGER NOT NULL,
    UNIQUE (submitter_key_id, send_id)
  );

  CREATE TABLE submissions (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL REFERENCES submission_batches(id),
    group_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('create', 'update')),
    product_id TEXT REFERENCES products(id),
    base_revision INTEGER,
    -- The natural key it would have once published (§4), for duplicate checks and superseding.
    manufacturer_key TEXT NOT NULL,
    catalog_number_norm TEXT NOT NULL,
    road_number_norm TEXT NOT NULL DEFAULT '',
    data TEXT NOT NULL CHECK (json_valid(data)),
    unlisted TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(unlisted)),
    source_note TEXT,
    submitter_key_id TEXT NOT NULL REFERENCES submitter_keys(id),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'superseded')),
    reviewed_by TEXT REFERENCES accounts(id),
    reviewed_at INTEGER,
    review_note TEXT,
    published_id TEXT REFERENCES products(id),
    published_revision INTEGER,
    published TEXT CHECK (published IS NULL OR json_valid(published)),
    corrected TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(corrected)),
    duplicate_of TEXT REFERENCES products(id),
    created_at INTEGER NOT NULL,
    CHECK ((kind = 'update') = (product_id IS NOT NULL)),
    CHECK (catalog_number_norm <> '')
  );
  CREATE INDEX submissions_status_idx ON submissions (status, created_at);
  CREATE INDEX submissions_batch_idx ON submissions (batch_id);
  CREATE INDEX submissions_group_idx ON submissions (group_id);
  CREATE INDEX submissions_key_idx ON submissions (submitter_key_id, status);
  CREATE INDEX submissions_product_idx ON submissions (product_id);

  CREATE TABLE api_tokens (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    scope TEXT NOT NULL CHECK (scope IN ('pending:read')),
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked_at INTEGER
  );
  `,
  // 6: a set's piece sold only in the set has no number of its own (the maintainer, 2026-12-12). It is
  // flagged, its number stays empty, and the natural key leaves numberless products out (the
  // reviewer spots duplicates among them; nothing can look them up by number anyway).
  `
  ALTER TABLE products ADD COLUMN in_set_only INTEGER NOT NULL DEFAULT 0 CHECK (in_set_only IN (0, 1));
  DROP INDEX products_natural_uq;
  CREATE UNIQUE INDEX products_natural_uq
    ON products (manufacturer_key, catalog_number_norm, road_number_norm)
    WHERE status <> 'withdrawn' AND catalog_number_norm <> '';
  `,
  // 7: series checklists (roadmap 6.3 SR6, design approved 2026-12-14): a maker's
  // numbered list, its places, and which catalog products fill each place. Never anyone's
  // progress. Sent from RailTally one series at a time (`series_submissions`, sharing the send
  // and key tables with products) and decided on the Review page.
  `
  CREATE TABLE series (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'withdrawn')),
    replaced_by TEXT REFERENCES series(id),
    manufacturer_key TEXT NOT NULL,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL,
    description TEXT,
    source TEXT NOT NULL CHECK (source IN ('manufacturer', 'community')),
    licence TEXT NOT NULL DEFAULT 'CC0-1.0',
    credit TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX series_natural_uq ON series (manufacturer_key, name_norm) WHERE status <> 'withdrawn';
  CREATE INDEX series_updated_idx ON series (updated_at, id);

  -- A place taken out is marked removed, never deleted, so installs that copied it can be told.
  CREATE TABLE series_entries (
    id TEXT PRIMARY KEY,
    series_id TEXT NOT NULL REFERENCES series(id),
    position INTEGER NOT NULL,
    number TEXT,
    number_norm TEXT,
    label TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'regular' CHECK (kind IN ('regular', 'special')),
    note TEXT,
    removed_at INTEGER,
    UNIQUE (id, series_id)
  );
  CREATE UNIQUE INDEX series_entries_number_uq ON series_entries (series_id, number_norm)
    WHERE number_norm IS NOT NULL AND removed_at IS NULL;

  -- A product fills one place per series (as in RailTally).
  CREATE TABLE series_entry_products (
    entry_id TEXT NOT NULL,
    series_id TEXT NOT NULL,
    product_id TEXT NOT NULL REFERENCES products(id),
    FOREIGN KEY (entry_id, series_id) REFERENCES series_entries(id, series_id),
    PRIMARY KEY (entry_id, product_id),
    UNIQUE (series_id, product_id)
  );
  CREATE INDEX series_entry_products_product_idx ON series_entry_products (product_id);

  CREATE TABLE series_submissions (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL REFERENCES submission_batches(id),
    kind TEXT NOT NULL CHECK (kind IN ('create', 'update')),
    series_id TEXT REFERENCES series(id),
    base_revision INTEGER,
    manufacturer_key TEXT NOT NULL,
    name_norm TEXT NOT NULL,
    data TEXT NOT NULL CHECK (json_valid(data)),
    source_note TEXT,
    submitter_key_id TEXT NOT NULL REFERENCES submitter_keys(id),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'superseded')),
    reviewed_by TEXT REFERENCES accounts(id),
    reviewed_at INTEGER,
    review_note TEXT,
    published_id TEXT REFERENCES series(id),
    published_revision INTEGER,
    published TEXT CHECK (published IS NULL OR json_valid(published)),
    corrected TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(corrected)),
    duplicate_of TEXT REFERENCES series(id),
    created_at INTEGER NOT NULL,
    CHECK ((kind = 'update') = (series_id IS NOT NULL))
  );
  CREATE INDEX series_submissions_status_idx ON series_submissions (status, created_at);
  CREATE INDEX series_submissions_key_idx ON series_submissions (submitter_key_id, status);
  `,
  // 8: barcode prefixes (the maintainer, 2026-12-16; docs/community-catalog.md §5, §7.1). Guesses
  // the maker (and sometimes the product number) of a box nobody has sent yet. Edited by the
  // maintainer on /admin/prefixes; installs read the list through GET /api/v1/barcode-prefixes.
  // Each row keeps one real barcode that proves it. Starts with the prefixes checked against
  // retailer listings on 2026-12-16.
  `
  CREATE TABLE barcode_prefixes (
    id TEXT PRIMARY KEY,
    prefix TEXT NOT NULL CHECK (prefix GLOB '[0-9]*' AND prefix NOT GLOB '*[^0-9]*'),
    length INTEGER NOT NULL CHECK (length BETWEEN 4 AND 20),
    manufacturer_key TEXT NOT NULL,
    scale_keys TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(scale_keys)),
    number_start INTEGER,
    number_length INTEGER,
    number_format TEXT,
    checked_with TEXT NOT NULL,
    note TEXT,
    updated_by TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (length, prefix)
  );
  INSERT INTO barcode_prefixes VALUES
    ('0193f0a0-0000-7000-8000-000000000001', '0022899', 13, 'mfr:bachmann', '[]', 7, 5, NULL, '022899136059', 'Bachmann 13605 (retailer listing)', 'maintainer', 1797379200000),
    ('0193f0a0-0000-7000-8000-000000000002', '0797534', 13, 'mfr:athearn', '["scale:ho","scale:n"]', 7, 5, NULL, '797534144323', 'Athearn ATH14432 (retailer listing)', 'maintainer', 1797379200000),
    ('0193f0a0-0000-7000-8000-000000000003', '0695140', 13, 'mfr:micro-trains', '[]', NULL, NULL, NULL, '695140032396', 'Micro-Trains 130 00 060 (retailer listing); the number is not in the code', 'maintainer', 1797379200000),
    ('0193f0a0-0000-7000-8000-000000000004', '4949727', 13, 'mfr:kato', '["scale:n","scale:ho"]', NULL, NULL, NULL, '4949727678535', 'Kato USA 106-102 (retailer listing); the number is not in the code', 'maintainer', 1797379200000),
    ('0193f0a0-0000-7000-8000-000000000005', '0724771', 13, 'mfr:woodland-scenics', '[]', NULL, NULL, NULL, '724771000419', 'Woodland Scenics Fine Turf (retailer listing)', 'maintainer', 1797379200000);
  `,
  // 9: trusted keys (the maintainer, 2026-12-18; docs/community-catalog.md §6.4). A trusted key's
  // products, corrections and series are approved as they arrive, unless a check flags them.
  `
  ALTER TABLE submitter_keys ADD COLUMN trusted_at INTEGER;
  `,
  // 10: credit for contributors (the maintainer, 2026-12-19; docs/community-catalog.md §6.8).
  // A contributor may choose to be credited by display name on the public pages. Names given
  // before this were promised private, so every existing key stays anonymous until its install
  // confirms (credit_decided_at is empty until it has answered). A public name is unique once
  // capitals, accents, spaces and punctuation are ignored (display_name_norm). Products keep who
  // created them and who last changed them through a published send or an admin edit or upload
  // (the key is empty for staff and manufacturer uploads); worked out from the approved
  // submissions for what is already published: a creating approval is the one made at the
  // moment the product was created, an approved correction later than that is an edit.
  `
  ALTER TABLE submitter_keys ADD COLUMN display_name_norm TEXT;
  ALTER TABLE submitter_keys ADD COLUMN credit_public_at INTEGER;
  ALTER TABLE submitter_keys ADD COLUMN credit_decided_at INTEGER;
  ALTER TABLE submitter_keys ADD COLUMN name_hidden_at INTEGER;
  CREATE UNIQUE INDEX submitter_keys_public_name_uq ON submitter_keys (display_name_norm)
    WHERE credit_public_at IS NOT NULL;
  ALTER TABLE products ADD COLUMN created_by_key_id TEXT REFERENCES submitter_keys(id);
  ALTER TABLE products ADD COLUMN edited_at INTEGER;
  ALTER TABLE products ADD COLUMN edited_by_key_id TEXT REFERENCES submitter_keys(id);
  CREATE INDEX products_created_by_idx ON products (created_by_key_id);
  UPDATE products SET created_by_key_id = (
    SELECT s.submitter_key_id FROM submissions s
     WHERE s.published_id = products.id AND s.status = 'approved' AND s.kind = 'create'
       AND ABS(s.reviewed_at - products.created_at) <= 2000
     ORDER BY s.reviewed_at, s.id LIMIT 1)
   WHERE source = 'community';
  UPDATE products SET edited_at = (
      SELECT s.reviewed_at FROM submissions s
       WHERE s.published_id = products.id AND s.status = 'approved' AND s.kind = 'update'
       ORDER BY s.reviewed_at DESC, s.id DESC LIMIT 1),
    edited_by_key_id = (
      SELECT s.submitter_key_id FROM submissions s
       WHERE s.published_id = products.id AND s.status = 'approved' AND s.kind = 'update'
       ORDER BY s.reviewed_at DESC, s.id DESC LIMIT 1)
   WHERE EXISTS (SELECT 1 FROM submissions s
       WHERE s.published_id = products.id AND s.status = 'approved' AND s.kind = 'update');
  `,
  // 11: repairs migration 10's last editor (Codex review of c244eda): it credited the last approved
  // correction even when staff changed the product afterwards. A real edit sets edited_at and
  // updated_at together, so a person credited with an edit that isn't the product's last change
  // is unknown, and left empty. A pack whose revision was bumped by a change to a piece it holds
  // (touchPacksHolding) also ends up unknown: leaving a credit empty is the safe side.
  `
  UPDATE products SET edited_at = NULL, edited_by_key_id = NULL
   WHERE edited_by_key_id IS NOT NULL AND ABS(edited_at - updated_at) > 2000;
  `,
  // 12: photos. A catalog that already ran the photos migration as its number 11 (origin/main
  // before the credit repair was added as 11) skipped that repair: it runs here for such a catalog,
  // recognised by the photos table already being there, and the table is made only if it isn't.
  `
  UPDATE products SET edited_at = NULL, edited_by_key_id = NULL
   WHERE edited_by_key_id IS NOT NULL AND ABS(edited_at - updated_at) > 2000
     AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'product_photos');

  -- Photos people send of their own models (docs/community-catalog.md 6.9, decided 2026-12-19).
  -- The files live in the data folder's photos/ folder, named by the sha256 of the stored copy.
  CREATE TABLE IF NOT EXISTS product_photos (
    id TEXT PRIMARY KEY,
    product_id TEXT NOT NULL REFERENCES products(id),
    submitter_key_id TEXT NOT NULL REFERENCES submitter_keys(id),
    send_id TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    thumb_bytes INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','removed')),
    review_note TEXT,
    reviewed_by TEXT,
    reviewed_at INTEGER,
    approved_at INTEGER,
    removed_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS product_photos_send_uq ON product_photos (submitter_key_id, send_id);
  -- The same file is never taken twice, and a removed one never comes back; only a rejected one may be sent again.
  CREATE UNIQUE INDEX IF NOT EXISTS product_photos_sha_uq ON product_photos (sha256) WHERE status <> 'rejected';
  CREATE INDEX IF NOT EXISTS product_photos_product_idx ON product_photos (product_id, status);
  CREATE INDEX IF NOT EXISTS product_photos_key_idx ON product_photos (submitter_key_id, created_at);
  `,
];

/**
 * Opens (creating if needed) and migrates the catalog database. `:memory:` for tests.
 * Before migrating a catalog that already has a schema, a copy goes into `backupDir`
 * (`pre-migration-v<from>-<time>.sqlite`, not pruned by the nightly backups); with no
 * `backupDir` such a migration is refused, as the server's is (CLAUDE.md rule 10;
 * adversarial review 2026-12-09 #12). `backupDir: null` is for tests only.
 */
export function openCatalog(path: string, opts: { backupDir?: string | null } = {}): CatalogDb {
  const db = new Database(path);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    const current = db.pragma('user_version', { simple: true }) as number;
    if (current > 0 && current < MIGRATIONS.length && path !== ':memory:') {
      if (opts.backupDir === undefined) {
        throw new Error('The catalog needs a backup folder before its database can be updated.');
      }
      if (opts.backupDir !== null) {
        mkdirSync(opts.backupDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        // VACUUM INTO writes a complete, consistent copy, or fails and stops the start.
        db.prepare('VACUUM INTO ?').run(join(opts.backupDir, `pre-migration-v${current}-${stamp}.sqlite`));
      }
    }
    migrate(db);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

function migrate(db: CatalogDb): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current >= MIGRATIONS.length) return;
  // Table rebuilds drop a table other tables point at, so foreign keys are off while migrating
  // (SQLite ignores this pragma inside a transaction) and checked before they go back on.
  db.pragma('foreign_keys = OFF');
  try {
    for (let v = current; v < MIGRATIONS.length; v++) {
      db.transaction(() => {
        db.exec(MIGRATIONS[v] as string);
        const broken = db.pragma('foreign_key_check') as unknown[];
        if (broken.length > 0) throw new Error(`Catalog migration ${v + 1} left ${broken.length} broken references.`);
        db.pragma(`user_version = ${v + 1}`);
      })();
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

export function audit(
  db: CatalogDb,
  entry: { actor: string; action: string; targetType: string; targetId?: string | null; detail?: unknown },
): void {
  db.prepare(
    'INSERT INTO audit_log (id, at, actor, action, target_type, target_id, detail) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(
    newId(),
    Date.now(),
    entry.actor,
    entry.action,
    entry.targetType,
    entry.targetId ?? null,
    JSON.stringify(entry.detail ?? {}),
  );
}

/**
 * A pack shows its pieces' names and numbers (and hides unpublished ones), so a change to a piece
 * changes every pack holding it: those get a new revision too, and the change feed lists them
 * (§13 2026-12-11, T7; Codex review of e8757bb).
 */
export function touchPacksHolding(db: CatalogDb, changed: string | string[], now: number): void {
  // A pack holding a pack shows it too (its pieces list): follow the chain, once each. Products
  // changed together (an upload) are walked from in one go; they have their new revision already.
  const start = Array.isArray(changed) ? changed : [changed];
  const seen = new Set<string>(start);
  const parentsOf = db.prepare('SELECT DISTINCT parent_id AS id FROM product_contents WHERE child_id = ?');
  const bump = db.prepare(
    "UPDATE products SET revision = revision + 1, updated_at = ? WHERE id = ? AND status <> 'withdrawn'",
  );
  const queue = [...start];
  while (queue.length > 0) {
    const id = queue.pop() as string;
    for (const { id: parent } of parentsOf.all(id) as { id: string }[]) {
      if (seen.has(parent)) continue;
      seen.add(parent);
      bump.run(now, parent);
      queue.push(parent);
    }
  }
}

/**
 * What would break RailTally's variety-pack rule if this product took this category and pack size:
 * a track pack with contents is 1 piece per pack and holds only track, and a piece a live track
 * pack holds stays track. RailTally refuses such a pack on copy (checkVarietyPack), so the
 * catalog never publishes one (Antigravity review K6). Empty when nothing breaks.
 */
export function trackPackProblems(
  db: CatalogDb,
  productId: string,
  after: { category: string; piecesPerPack: number },
): string[] {
  const problems: string[] = [];
  const pieces = db
    .prepare(
      "SELECT k.category FROM product_contents c JOIN products k ON k.id = c.child_id WHERE c.parent_id = ? AND k.status <> 'withdrawn'",
    )
    .all(productId) as { category: string }[];
  if (after.category === 'track' && pieces.length > 0) {
    if (after.piecesPerPack !== 1)
      problems.push('a track pack with contents has 1 piece per pack (its pieces are in contents)');
    if (pieces.some((p) => p.category !== 'track')) problems.push('a track pack holds only track');
  }
  if (after.category !== 'track') {
    const holder = db
      .prepare(
        "SELECT p.catalog_number AS number FROM product_contents c JOIN products p ON p.id = c.parent_id WHERE c.child_id = ? AND p.category = 'track' AND p.status <> 'withdrawn' LIMIT 1",
      )
      .get(productId) as { number: string } | undefined;
    if (holder) problems.push(`track pack ${holder.number} holds it, so it stays track`);
  }
  return problems;
}
