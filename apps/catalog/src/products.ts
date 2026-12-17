// Catalog products: the shape the API and the export publish, and the lookups RailTally uses
// (docs/community-catalog.md §7.1). Catalog numbers and barcodes are matched with the same
// normalization as RailTally (`@railtally/core/normalize`), so "176-8521" finds "1768521".

import { normalizeBarcode, normalizeCatalogNumber, normalizeCode } from '@railtally/core/normalize';
import type { CatalogDb, Licence } from './db.ts';

export interface Release {
  label: string | null;
  on: string | null;
  precision: 'day' | 'month' | 'year' | null;
  msrpMinor: number | null;
  msrpCurrency: string | null;
  /**
   * The licence and credit of the upload this release came from (Codex adversarial review
   * 2026-12-09, batch 8: each release keeps its own). Missing on releases stored before then:
   * they take the product's.
   */
  licence?: Licence;
  credit?: string | null;
}

/** Most to least restrictive: a product is published under the strictest licence of its parts. */
const LICENCE_RANK: Record<Licence, number> = { 'CC0-1.0': 0, 'CC-BY-4.0': 1, 'ODbL-1.0': 2 };

/**
 * The licence a product's data as a whole is under, and every credit it needs: the product's
 * own (from its latest upload) and each release's, so a newer upload under another licence
 * never drops the credit older release data still requires.
 */
export function licenceOf(
  licence: Licence,
  credit: string | null,
  releases: readonly Release[],
): { licence: Licence; credits: string[] } {
  let strictest = licence;
  const credits: string[] = credit ? [credit] : [];
  for (const r of releases) {
    const l = r.licence ?? licence;
    if (LICENCE_RANK[l] > LICENCE_RANK[strictest]) strictest = l;
    const c = r.credit === undefined ? credit : r.credit;
    if (c && !credits.includes(c)) credits.push(c);
  }
  return { licence: strictest, credits };
}

/** A product as published (API answers and export lines). */
export interface CatalogProduct {
  id: string;
  revision: number;
  status: 'published' | 'needs_reference' | 'withdrawn';
  replacedBy: string | null;
  category: string;
  manufacturerKey: string;
  productLineKey: string | null;
  /** Empty for a set's piece sold only in the set (`inSetOnly`). */
  catalogNumber: string;
  /** A piece sold only in a set: no number of its own (the maintainer, 2026-12-12). */
  inSetOnly: boolean;
  scaleKey: string | null;
  name: string;
  roadNameKey: string | null;
  roadNumber: string | null;
  reportingMark: string | null;
  paintScheme: string | null;
  carTypeKey: string | null;
  prototypeModelKey: string | null;
  trackSystemKey: string | null;
  piecesPerPack: number;
  isKit: boolean;
  discontinued: boolean;
  attributes: Record<string, unknown>;
  releases: Release[];
  identifiers: { kind: string; value: string }[];
  /**
   * What a set or pack holds: another catalog product (its id, number and name), or a described
   * piece without one. Track variety packs list their pieces (§13 2026-12-11, T7).
   */
  contents: ProductContent[];
  source: 'manufacturer' | 'community';
  /** The strictest licence of the product's data (its fields and every release). */
  licence: Licence;
  /** Every credit the data needs, joined with "; " (null = none). */
  credit: string | null;
  /** The same credits one by one. */
  credits: string[];
  updatedAt: number;
}

export interface ProductContent {
  productId: string | null;
  catalogNumber: string | null;
  name: string | null;
  quantity: number;
}

interface ProductRow {
  id: string;
  revision: number;
  status: CatalogProduct['status'];
  replaced_by: string | null;
  category: string;
  manufacturer_key: string;
  product_line_key: string | null;
  catalog_number: string;
  scale_key: string | null;
  name: string;
  road_name_key: string | null;
  road_number: string | null;
  reporting_mark: string | null;
  paint_scheme: string | null;
  car_type_key: string | null;
  prototype_model_key: string | null;
  track_system_key: string | null;
  pieces_per_pack: number;
  is_kit: number;
  in_set_only: number;
  discontinued: number;
  attributes: string;
  releases: string;
  source: CatalogProduct['source'];
  licence: Licence;
  credit: string | null;
  updated_at: number;
}

function identifiersOf(db: CatalogDb, ids: string[]): Map<string, { kind: string; value: string }[]> {
  const out = new Map<string, { kind: string; value: string }[]>();
  if (!ids.length) return out;
  const rows = db
    .prepare(
      `SELECT product_id, kind, value FROM product_identifiers WHERE product_id IN (${ids.map(() => '?').join(',')}) ORDER BY kind, value`,
    )
    .all(...ids) as { product_id: string; kind: string; value: string }[];
  for (const r of rows) out.set(r.product_id, [...(out.get(r.product_id) ?? []), { kind: r.kind, value: r.value }]);
  return out;
}

function contentsOf(db: CatalogDb, ids: string[]): Map<string, ProductContent[]> {
  const out = new Map<string, ProductContent[]>();
  if (!ids.length) return out;
  const rows = db
    .prepare(
      `SELECT c.parent_id, c.child_id, p.catalog_number AS catalog_number,
              COALESCE(p.name, c.name) AS name, c.quantity
         FROM product_contents c LEFT JOIN products p ON p.id = c.child_id
        WHERE c.parent_id IN (${ids.map(() => '?').join(',')})
          -- A piece that isn't published (withdrawn, or waiting on a list entry) is never shown
          -- through its pack (Codex review of 0629626).
          AND (c.child_id IS NULL OR p.status = 'published')
        ORDER BY c.parent_id, catalog_number, name, c.id`,
    )
    .all(...ids) as {
    parent_id: string;
    child_id: string | null;
    catalog_number: string | null;
    name: string | null;
    quantity: number;
  }[];
  for (const r of rows)
    out.set(r.parent_id, [
      ...(out.get(r.parent_id) ?? []),
      { productId: r.child_id, catalogNumber: r.catalog_number, name: r.name, quantity: r.quantity },
    ]);
  return out;
}

export function toProducts(db: CatalogDb, rows: ProductRow[]): CatalogProduct[] {
  const idents = identifiersOf(
    db,
    rows.map((r) => r.id),
  );
  const contents = contentsOf(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => {
    const releases = JSON.parse(r.releases) as Release[];
    const terms = licenceOf(r.licence, r.credit, releases);
    return {
      id: r.id,
      revision: r.revision,
      status: r.status,
      replacedBy: r.replaced_by,
      category: r.category,
      manufacturerKey: r.manufacturer_key,
      productLineKey: r.product_line_key,
      catalogNumber: r.catalog_number,
      inSetOnly: r.in_set_only === 1,
      scaleKey: r.scale_key,
      name: r.name,
      roadNameKey: r.road_name_key,
      roadNumber: r.road_number,
      reportingMark: r.reporting_mark,
      paintScheme: r.paint_scheme,
      carTypeKey: r.car_type_key,
      prototypeModelKey: r.prototype_model_key,
      trackSystemKey: r.track_system_key,
      piecesPerPack: r.pieces_per_pack,
      isKit: r.is_kit === 1,
      discontinued: r.discontinued === 1,
      attributes: JSON.parse(r.attributes) as Record<string, unknown>,
      releases,
      identifiers: idents.get(r.id) ?? [],
      contents: contents.get(r.id) ?? [],
      source: r.source,
      licence: terms.licence,
      credit: terms.credits.length ? terms.credits.join('; ') : null,
      credits: terms.credits,
      updatedAt: r.updated_at,
    };
  });
}

/** One product; a withdrawn duplicate leads to the product that replaced it. */
export function getProduct(db: CatalogDb, id: string): CatalogProduct | null {
  let current = id;
  for (let hops = 0; hops < 5; hops++) {
    const row = db.prepare('SELECT * FROM products WHERE id = ?').get(current) as ProductRow | undefined;
    if (!row) return null;
    if (row.status !== 'withdrawn' || !row.replaced_by) return toProducts(db, [row])[0] ?? null;
    current = row.replaced_by;
  }
  return null;
}

/**
 * One product as the public API shows it: published, or withdrawn (which leads to its
 * replacement). Products waiting for a reference fix (needs_reference) aren't public yet
 * (L2 review A6). A withdrawn product with no replacement shows none of its facts, only that it
 * was withdrawn: it may have been withdrawn for text that should never have been public
 * (Codex review #24). The changes feed still tells installs it was withdrawn.
 */
export function getPublicProduct(db: CatalogDb, id: string): CatalogProduct | 'withdrawn' | null {
  let current = id;
  for (let hops = 0; hops < 5; hops++) {
    const row = db.prepare('SELECT status, replaced_by FROM products WHERE id = ?').get(current) as
      | { status: string; replaced_by: string | null }
      | undefined;
    if (!row || row.status === 'needs_reference') return null;
    if (row.status === 'withdrawn' && !row.replaced_by) return 'withdrawn';
    if (row.status !== 'withdrawn') return getProduct(db, current);
    current = row.replaced_by as string;
  }
  return null;
}

export interface SearchInput {
  catalog?: string;
  maker?: string;
  barcode?: string;
  q?: string;
  scale?: string;
  /** Used by the public search page. */
  category?: string;
  /** Any of these stored categories (the API's `category=`, mapped as the client sees them). */
  categories?: string[];
  limit?: number;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Published products matching every given filter, best matches first. */
export function searchProducts(db: CatalogDb, input: SearchInput): CatalogProduct[] {
  const where = ["p.status = 'published'"];
  const params: unknown[] = [];
  let order = 'p.name';
  const orderParams: unknown[] = [];
  const catalog = normalizeCatalogNumber(input.catalog);
  if (catalog) {
    where.push("p.catalog_number_norm LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(catalog)}%`);
    // Exact match first, then the shortest numbers containing it.
    order =
      'CASE WHEN p.catalog_number_norm = ? THEN 0 ELSE 1 END, length(p.catalog_number_norm), p.catalog_number_norm';
    orderParams.push(catalog);
  }
  // A barcode with letters or no digits matches nothing, rather than an unrelated code's digits
  // or (with the filter left out) every product (Codex review of c1da3fc).
  if (input.barcode?.trim() && (/\p{L}/u.test(input.barcode) || !normalizeBarcode(input.barcode))) return [];
  const barcode = normalizeBarcode(input.barcode);
  if (barcode) {
    where.push('p.id IN (SELECT product_id FROM product_identifiers WHERE value_norm = ?)');
    params.push(barcode);
  }
  if (input.maker) {
    where.push('p.manufacturer_key = ?');
    params.push(input.maker);
  }
  if (input.scale) {
    where.push('p.scale_key = ?');
    params.push(input.scale);
  }
  if (input.category) {
    where.push('p.category = ?');
    params.push(input.category);
  }
  if (input.categories) {
    where.push(`p.category IN (${input.categories.map(() => '?').join(', ') || 'NULL'})`);
    params.push(...input.categories);
  }
  const q = input.q?.trim();
  if (q) {
    // Every word must appear somewhere in the product's search text.
    for (const word of q.split(/\s+/).slice(0, 6)) {
      const norm = normalizeCode(word);
      if (!norm) continue;
      where.push("p.search_norm LIKE ? ESCAPE '\\'");
      params.push(`%${escapeLike(norm)}%`);
    }
  }
  const limit = Math.max(1, Math.min(input.limit ?? 25, 100));
  const rows = db
    .prepare(`SELECT p.* FROM products p WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${limit}`)
    .all(...params, ...orderParams) as ProductRow[];
  return toProducts(db, rows);
}

/**
 * A manufacturer named among the search words ("walthers hopper", "micro trains boxcar"): the
 * longest run of up to three words that `resolve` recognises as a maker (name, alias or key),
 * and the words left over. Search then narrows to that maker, alongside the plain word search.
 */
export function findMakerInWords(
  q: string,
  resolve: (name: string) => string | null,
): { maker: string; rest: string } | null {
  const words = q.trim().split(/\s+/).filter(Boolean).slice(0, 6);
  for (let len = Math.min(3, words.length); len >= 1; len--) {
    for (let i = 0; i + len <= words.length; i++) {
      const maker = resolve(words.slice(i, i + len).join(' '));
      if (maker) return { maker, rest: [...words.slice(0, i), ...words.slice(i + len)].join(' ') };
    }
  }
  return null;
}

/**
 * Text search for people: a maker's name among the words narrows to that maker (first), then
 * the plain word search, without duplicates. With an explicit maker, or no maker named, it's
 * the plain search.
 */
export function searchWithMakerWords(
  db: CatalogDb,
  input: SearchInput,
  resolve: ((name: string) => string | null) | null,
): CatalogProduct[] {
  const limit = Math.max(1, Math.min(input.limit ?? 25, 100));
  const q = input.q?.trim() ?? '';
  const named = q && !input.maker && resolve ? findMakerInWords(q, resolve) : null;
  const byMaker = named ? searchProducts(db, { ...input, maker: named.maker, q: named.rest || undefined, limit }) : [];
  const byText = q ? searchProducts(db, { ...input, limit }) : [];
  const seen = new Set<string>();
  return [...byMaker, ...byText].filter((p) => !seen.has(p.id) && seen.add(p.id)).slice(0, limit);
}

export interface CatalogChange {
  id: string;
  revision: number;
  status: string;
  replacedBy: string | null;
  updatedAt: number;
}

/**
 * Ids and revisions changed since an instant, for RailTally's update checks, a page at a
 * time (L2 review F1). Ordered by (updated_at, id); `after` is the last id of the previous
 * page, so products changed in the same millisecond are never skipped at a page edge. `next`
 * is the cursor for the following page, or null on the last one. Products waiting for a
 * reference fix aren't public, so they're left out.
 */
export function changesSince(
  db: CatalogDb,
  since: number,
  after: string | null = null,
  limit = 1000,
): { changes: CatalogChange[]; next: { since: number; after: string } | null } {
  const rows = db
    .prepare(
      `SELECT id, revision, status, replaced_by, updated_at FROM products
       WHERE status != 'needs_reference' AND (updated_at > ? OR (updated_at = ? AND id > ?))
       ORDER BY updated_at, id LIMIT ?`,
    )
    .all(since, since, after ?? '\uffff', limit) as {
    id: string;
    revision: number;
    status: string;
    replaced_by: string | null;
    updated_at: number;
  }[];
  const changes = rows.map((r) => ({
    id: r.id,
    revision: r.revision,
    status: r.status,
    replacedBy: r.replaced_by,
    updatedAt: r.updated_at,
  }));
  const last = changes.at(-1);
  return { changes, next: changes.length === limit && last ? { since: last.updatedAt, after: last.id } : null };
}

/** The newest published products, for the home page. */
export function recentProducts(db: CatalogDb, limit: number): CatalogProduct[] {
  const rows = db
    .prepare("SELECT * FROM products WHERE status = 'published' ORDER BY created_at DESC, id DESC LIMIT ?")
    .all(limit) as ProductRow[];
  return toProducts(db, rows);
}

/** Every published product, for the nightly export. */
export function* allPublished(db: CatalogDb, batch = 500): Generator<CatalogProduct> {
  let after = '';
  for (;;) {
    const rows = db
      .prepare("SELECT * FROM products WHERE status = 'published' AND id > ? ORDER BY id LIMIT ?")
      .all(after, batch) as ProductRow[];
    if (!rows.length) return;
    yield* toProducts(db, rows);
    after = (rows[rows.length - 1] as ProductRow).id;
  }
}
