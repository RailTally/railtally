// The catalog's own database (docs/community-catalog.md §5): one SQLite file, separate from
// any RailTally install. Plain SQL with a forward-only migration list (PRAGMA user_version), so
// the schema reads top to bottom here. Never edit a migration that has shipped; add a new one.

import { CATEGORIES } from '@railtally/shared';
import Database from 'better-sqlite3';
import { uuidv7 } from 'uuidv7';

export type CatalogDb = Database.Database;

export const newId = (): string => uuidv7();

export const LICENCES = ['CC0-1.0', 'CC-BY-4.0', 'ODbL-1.0'] as const;
export type Licence = (typeof LICENCES)[number];
export const IDENTIFIER_KINDS = ['upc', 'ean', 'jan', 'mfr_sku'] as const;

const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

const MIGRATIONS: string[] = [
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
];

/** Opens (creating if needed) and migrates the catalog database. `:memory:` for tests. */
export function openCatalog(path: string): CatalogDb {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

function migrate(db: CatalogDb): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v] as string);
      db.pragma(`user_version = ${v + 1}`);
    })();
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
