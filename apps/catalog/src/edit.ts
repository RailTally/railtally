// Editing and withdrawing products from the admin web interface (docs/community-catalog.md
// §6.5, §6.6). Every change bumps the product's revision (so RailTally's update checks see it)
// and is written to the audit log with what changed.

import { normalizeCatalogNumber, normalizeRoadNumber } from '@railtally/core/normalize';
import { CATEGORIES } from '@railtally/shared';
import { audit, type CatalogDb, touchPacksHolding, trackPackProblems } from './db.ts';
import type { References, RefKind } from './references.ts';
import { relinkWithdrawnProduct } from './series.ts';
import { TEXT_MAX } from './submissions.ts';
import { searchText } from './upload.ts';

/** The fields a form sends (all text; empty = none). */
export interface ProductEdit {
  category: string;
  catalogNumber: string;
  name: string;
  scale: string;
  roadName: string;
  roadNumber: string;
  reportingMark: string;
  paintScheme: string;
  carType: string;
  prototypeModel: string;
  productLine: string;
  trackSystem: string;
  piecesPerPack: string;
  isKit: boolean;
  discontinued: boolean;
}

export type EditResult = { ok: true; changed: string[] } | { ok: false; problems: string[] };

interface Row extends Record<string, unknown> {
  id: string;
  revision: number;
  status: string;
  manufacturer_key: string;
}

export function updateProduct(
  db: CatalogDb,
  refs: References,
  id: string,
  input: ProductEdit,
  actor: string,
): EditResult {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as Row | undefined;
  if (!row) return { ok: false, problems: ['No such product.'] };
  if (row.status === 'withdrawn') return { ok: false, problems: ['A withdrawn product can’t be edited.'] };
  const problems: string[] = [];
  const maker = row.manufacturer_key;
  const ref = (kind: RefKind, label: string, value: string) => {
    const v = value.trim();
    if (!v) return null;
    const found = refs.resolve(kind, v, maker);
    if (!found) problems.push(`${label} "${v}" isn't in the built-in lists (or matches several; use its key).`);
    return found?.key ?? null;
  };
  const category = input.category.trim();
  if (!(CATEGORIES as readonly string[]).includes(category)) problems.push('Pick a category.');
  const catalogNumber = input.catalogNumber.trim();
  const catalogNorm = normalizeCatalogNumber(catalogNumber);
  // A set's piece sold only in the set has none of its own (the maintainer, 2026-12-12).
  const inSetOnly = row.in_set_only === 1;
  if (inSetOnly && catalogNorm) problems.push('This piece is only sold in a set: it has no catalog number of its own.');
  if (!inSetOnly && !catalogNorm) problems.push('A catalog number is needed.');
  const name = input.name.trim();
  if (!name) problems.push('A name is needed.');
  if (name.length > TEXT_MAX.name) problems.push(`The name is too long (${TEXT_MAX.name} characters at most).`);
  if (catalogNumber.length > TEXT_MAX.catalogNumber)
    problems.push(`The catalog number is too long (${TEXT_MAX.catalogNumber} characters at most).`);
  if (input.roadNumber.trim().length > TEXT_MAX.roadNumber)
    problems.push(`The road number is too long (${TEXT_MAX.roadNumber} characters at most).`);
  if (input.paintScheme.trim().length > TEXT_MAX.paintScheme)
    problems.push(`The paint scheme is too long (${TEXT_MAX.paintScheme} characters at most).`);
  const pieces = Number(input.piecesPerPack.trim() || '1');
  if (!Number.isInteger(pieces) || pieces < 1) problems.push('Pieces per pack must be a whole number of 1 or more.');
  const roadNumber = input.roadNumber.trim() || null;
  const mark = input.reportingMark.trim().toUpperCase() || null;
  if (mark && !/^[A-Z][A-Z&]{0,5}$/.test(mark)) problems.push('A reporting mark is 1-6 letters.');

  const next = {
    category,
    catalog_number: catalogNumber,
    catalog_number_norm: catalogNorm ?? '',
    name,
    scale_key: ref('scale', 'Scale', input.scale),
    road_name_key: ref('road_name', 'Road name', input.roadName),
    road_number: roadNumber,
    road_number_norm: normalizeRoadNumber(roadNumber) ?? '',
    reporting_mark: mark,
    paint_scheme: input.paintScheme.trim() || null,
    car_type_key: ref('car_type', 'Car type', input.carType),
    prototype_model_key: ref('prototype_model', 'Prototype model', input.prototypeModel),
    product_line_key: ref('product_line', 'Product line', input.productLine),
    track_system_key: ref('track_system', 'Track system', input.trackSystem),
    pieces_per_pack: Number.isInteger(pieces) && pieces >= 1 ? pieces : 1,
    is_kit: input.isKit ? 1 : 0,
    discontinued: input.discontinued ? 1 : 0,
  };
  if (!problems.length)
    for (const m of trackPackProblems(db, id, { category, piecesPerPack: next.pieces_per_pack }))
      problems.push(`${m[0]?.toUpperCase()}${m.slice(1)}.`);
  if (problems.length) return { ok: false, problems };

  const clash = !next.catalog_number_norm
    ? undefined
    : (db
        .prepare(
          "SELECT id, name FROM products WHERE manufacturer_key = ? AND catalog_number_norm = ? AND road_number_norm = ? AND status <> 'withdrawn' AND id <> ?",
        )
        .get(maker, next.catalog_number_norm, next.road_number_norm, id) as { id: string; name: string } | undefined);
  if (clash) {
    return {
      ok: false,
      problems: [`Another product already has this catalog and road number: ${clash.name} (${clash.id}).`],
    };
  }

  const changed = Object.entries(next).filter(([k, v]) => row[k] !== v);
  if (!changed.length) return { ok: true, changed: [] };
  const now = Date.now();
  const cols = {
    ...next,
    search_norm: searchText(next, refs),
    revision: row.revision + 1,
    updated_at: now,
    // Staff's own edit: credited to the catalog team (§6.8).
    edited_at: now,
    edited_by_key_id: null,
  };
  db.transaction(() => {
    db.prepare(
      `UPDATE products SET ${Object.keys(cols)
        .map((k) => `${k} = ?`)
        .join(', ')} WHERE id = ?`,
    ).run(...Object.values(cols), id);
    touchPacksHolding(db, id, cols.updated_at);
    audit(db, {
      actor,
      action: 'edit',
      targetType: 'products',
      targetId: id,
      detail: Object.fromEntries(changed.filter(([k]) => !k.endsWith('_norm')).map(([k, v]) => [k, [row[k], v]])),
    });
  })();
  return { ok: true, changed: changed.map(([k]) => k).filter((k) => !k.endsWith('_norm')) };
}

/**
 * Withdraws a product: a duplicate points at the product it duplicates (installs that linked it
 * are pointed there on their next update check); a plain mistake has no replacement.
 */
export function withdrawProduct(
  db: CatalogDb,
  id: string,
  replacedBy: string | null,
  reason: string,
  actor: string,
): { ok: true } | { ok: false; problem: string } {
  const row = db.prepare('SELECT id, revision, status FROM products WHERE id = ?').get(id) as
    | { id: string; revision: number; status: string }
    | undefined;
  if (!row) return { ok: false, problem: 'No such product.' };
  if (row.status === 'withdrawn') return { ok: false, problem: 'It’s already withdrawn.' };
  if (replacedBy) {
    if (replacedBy === id) return { ok: false, problem: 'A product can’t replace itself.' };
    const target = db.prepare('SELECT status FROM products WHERE id = ?').get(replacedBy) as
      | { status: string }
      | undefined;
    if (target?.status !== 'published')
      return { ok: false, problem: 'The replacement must be a published product (paste its id).' };
  }
  db.transaction(() => {
    db.prepare(
      "UPDATE products SET status = 'withdrawn', replaced_by = ?, revision = ?, updated_at = ? WHERE id = ?",
    ).run(replacedBy, row.revision + 1, Date.now(), id);
    touchPacksHolding(db, id, Date.now());
    relinkWithdrawnProduct(db, id, replacedBy, Date.now());
    audit(db, {
      actor,
      action: 'withdraw',
      targetType: 'products',
      targetId: id,
      detail: { replacedBy, reason: reason.trim() },
    });
  })();
  return { ok: true };
}
