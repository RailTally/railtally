// Numbers for the public home page: how big the catalog is and what's in it. Published
// products only; plain counts, nothing about visitors.

import type { CatalogDb } from './db.ts';
import { type CatalogProduct, recentProducts } from './products.ts';

export interface CatalogStats {
  products: number;
  manufacturers: number;
  scales: number;
  roadNames: number;
  barcodes: number;
  /** Earliest and latest release year, when any release has a date. */
  releaseYears: { from: number; to: number } | null;
  lastUpdated: number | null;
  byCategory: { key: string; n: number }[];
  byScale: { key: string; n: number }[];
  byMaker: { key: string; n: number }[];
  recent: CatalogProduct[];
}

const PUBLISHED = "status = 'published'";

export function catalogStats(db: CatalogDb): CatalogStats {
  const totals = db
    .prepare(
      `SELECT count(*) AS products, count(DISTINCT manufacturer_key) AS makers, count(DISTINCT scale_key) AS scales,
              count(DISTINCT road_name_key) AS roads, max(updated_at) AS last
       FROM products WHERE ${PUBLISHED}`,
    )
    .get() as { products: number; makers: number; scales: number; roads: number; last: number | null };
  const barcodes = db
    .prepare(
      `SELECT count(*) AS n FROM product_identifiers i JOIN products p ON p.id = i.product_id
       WHERE p.${PUBLISHED} AND i.kind <> 'mfr_sku'`,
    )
    .get() as { n: number };
  const years = db
    .prepare(
      `SELECT min(substr(json_extract(r.value, '$.on'), 1, 4)) AS a, max(substr(json_extract(r.value, '$.on'), 1, 4)) AS z
       FROM products p, json_each(p.releases) r
       WHERE p.${PUBLISHED} AND json_extract(r.value, '$.on') IS NOT NULL`,
    )
    .get() as { a: string | null; z: string | null };
  const group = (col: string) =>
    db
      .prepare(
        `SELECT ${col} AS key, count(*) AS n FROM products WHERE ${PUBLISHED} AND ${col} IS NOT NULL
         GROUP BY ${col} ORDER BY n DESC, ${col}`,
      )
      .all() as { key: string; n: number }[];
  return {
    products: totals.products,
    manufacturers: totals.makers,
    scales: totals.scales,
    roadNames: totals.roads,
    barcodes: barcodes.n,
    releaseYears: years.a && years.z ? { from: Number(years.a), to: Number(years.z) } : null,
    lastUpdated: totals.last,
    byCategory: group('category'),
    byScale: group('scale_key'),
    byMaker: group('manufacturer_key'),
    recent: recentProducts(db, 6),
  };
}
