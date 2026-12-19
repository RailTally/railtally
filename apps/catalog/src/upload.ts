// Manufacturer uploads (docs/community-catalog.md §6.1): a spreadsheet of one maker's products
// is checked row by row, shown as a dry run (new / changed / unchanged / problems), and applied
// as one batch only when asked. Applied rows are published straight away as the manufacturer's
// own data; products missing from a later upload are kept (people still own them).
//
// Columns (header names, any case, spaces or underscores; see TEMPLATE_COLUMNS):
//   category, catalog_number, name (required), scale, road_name, road_number, reporting_mark,
//   paint_scheme, car_type, prototype_model, product_line, track_system, pieces_per_pack,
//   is_kit, discontinued, release_label, release_date, msrp, msrp_currency, upc, ean, jan, mfr_sku,
//   contents
// Reference columns take a seed key (`road:bnsf`) or the name people write ("BNSF").
// `contents` lists what a set or pack holds by this maker's catalog numbers, "20-000 x4; 20-020 x2"
// (§13 2026-12-11, T7): each must be in the same file or already in the catalog. Left empty, the
// product holds nothing; without the column, contents already stored are kept.

import { parseAmountMinor } from '@railtally/core/amount';
import {
  isValidGtin,
  normalizeBarcode,
  normalizeCatalogNumber,
  normalizeCode,
  normalizeRoadNumber,
} from '@railtally/core/normalize';
import { type CellValue, excelDate, readSpreadsheet } from '@railtally/importers';
import { CATEGORIES } from '@railtally/shared';
import { audit, type CatalogDb, IDENTIFIER_KINDS, type Licence, newId, touchPacksHolding } from './db.ts';
import type { Release } from './products.ts';
import type { References, RefKind } from './references.ts';
import { retakeApprovalSnapshots, waitingEntries } from './review.ts';

export const TEMPLATE_COLUMNS = [
  'category',
  'catalog_number',
  'name',
  'scale',
  'road_name',
  'road_number',
  'reporting_mark',
  'paint_scheme',
  'car_type',
  'prototype_model',
  'product_line',
  'track_system',
  'pieces_per_pack',
  'is_kit',
  'discontinued',
  'release_label',
  'release_date',
  'msrp',
  'msrp_currency',
  'upc',
  'ean',
  'jan',
  'mfr_sku',
  'contents',
] as const;

export const UPLOAD_SOURCES = ['manufacturer', 'community'] as const;
export type UploadSource = (typeof UPLOAD_SOURCES)[number];

export interface UploadOptions {
  manufacturerKey: string;
  licence: Licence;
  /**
   * Who made the list: the manufacturer (their own list, the default) or the community (a list
   * the catalog's people put together from boxes and notes, the maintainer 2026-12-14). A community upload
   * is CC0, like every community fact (docs/community-catalog.md §10), and never replaces a
   * manufacturer's product credited to someone else.
   */
  source?: UploadSource;
  /**
   * A community upload relabelling rows we uploaded before as the manufacturer's by mistake. Only
   * a product carrying the same credit line is relabelled, and only when this is ticked: a
   * matching credit alone never relicenses manufacturer data (Codex adversarial review of
   * 0d2125d).
   */
  relabel?: boolean;
  /**
   * Set by the dry run: the products (id → revision) it showed for relabelling. Publish relabels
   * only those, unchanged since (Codex review of 10d8d6f); a product added or changed in between
   * needs a fresh dry run.
   */
  relabelOnly?: Record<string, number>;
  /**
   * The thank-you shown with every product from this upload, whatever the licence (the maintainer,
   * 2026-12-02). Empty = "Product data from <maker>" for a manufacturer's list, none for the
   * community's. For CC BY it is also the required credit.
   */
  credit?: string | null;
  /** Who agreed to the licence, when and how (kept privately). */
  permission: string;
  uploadedBy: string;
  fileName: string;
  /** Currency for msrp when a row has none. */
  currency?: string;
}

/** A row ready to write: product columns plus identifiers. */
interface ParsedRow {
  line: number;
  fields: {
    category: string;
    catalog_number: string;
    catalog_number_norm: string;
    name: string;
    road_number: string | null;
    road_number_norm: string;
    // The rest are left out when the file has no such column: a product keeps what it has
    // (the maintainer, 2026-12-14: nothing is deleted unless its column is there and empty).
    scale_key?: string | null;
    road_name_key?: string | null;
    reporting_mark?: string | null;
    paint_scheme?: string | null;
    car_type_key?: string | null;
    prototype_model_key?: string | null;
    product_line_key?: string | null;
    track_system_key?: string | null;
    pieces_per_pack?: number;
    is_kit?: number;
    discontinued?: number;
  };
  release: Release | null;
  identifiers: { kind: string; value: string; value_norm: string }[];
  /** The barcode and code kinds the file has columns for: only those are replaced. */
  identifierKinds: string[];
  /** Whether the file has release date / price columns: a matched release keeps the others. */
  releaseColumns: { date: boolean; msrp: boolean };
  /** Without a contents column: the linked products it keeps, for the checks. */
  keptContents?: { catalogNorm: string; roadNorm: string; category: string }[];
  /** What it holds, by this maker's catalog numbers; undefined when the file has no such column. */
  contents?: { catalogNorm: string; quantity: number }[];
}

export interface PlanEntry {
  line: number;
  catalogNumber: string;
  roadNumber: string | null;
  name: string;
  productId?: string;
  /** Changed fields: name → [old, new]. */
  changes?: Record<string, [unknown, unknown]>;
}

export interface UploadPlan {
  options: UploadOptions;
  new: PlanEntry[];
  changed: PlanEntry[];
  unchanged: PlanEntry[];
  problems: { line: number; message: string }[];
  /** Internal: rows to write. */
  rows: ParsedRow[];
}

const header = (v: CellValue) =>
  String(v ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
const text = (v: CellValue | undefined): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};
const yes = (v: CellValue | undefined) => /^(1|true|yes|y|x)$/i.test(String(v ?? '').trim());

function releaseDate(v: CellValue | undefined): { on: string; precision: Release['precision'] } | null | 'bad' {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  if (typeof v === 'number' && v > 3000) {
    const on = excelDate(v);
    return on ? { on, precision: 'day' } : 'bad';
  }
  const s = String(v).trim();
  if (/^\d{4}$/.test(s)) return { on: `${s}-01-01`, precision: 'year' };
  if (/^\d{4}-\d{2}$/.test(s)) return { on: `${s}-01`, precision: 'month' };
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { on: s, precision: 'day' };
  return 'bad';
}

const digitsOf = (currency: string) => {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return null;
  }
};

/** Reads and checks the file; writes nothing. */
export function planUpload(db: CatalogDb, refs: References, bytes: Uint8Array, given: UploadOptions): UploadPlan {
  const makerRef = refs.get('manufacturer', given.manufacturerKey);
  const source: UploadSource = given.source ?? 'manufacturer';
  // Every manufacturer upload credits its maker, CC0 included (docs/community-catalog.md §10).
  // A community list isn't the maker's, so it has only the credit typed for it.
  const credit =
    given.credit?.trim().slice(0, 300) ||
    (makerRef && source === 'manufacturer' ? `Product data from ${makerRef.name}` : null);
  const licence: Licence = source === 'community' ? 'CC0-1.0' : given.licence;
  const options: UploadOptions = { ...given, source, licence, credit };
  const plan: UploadPlan = { options, new: [], changed: [], unchanged: [], problems: [], rows: [] };
  if (!makerRef) {
    plan.problems.push({
      line: 0,
      message: `Unknown manufacturer key "${options.manufacturerKey}" (see seed-data/manufacturers.csv).`,
    });
    return plan;
  }
  const sheet = readSpreadsheet(bytes, options.fileName)[0];
  if (!sheet || sheet.rows.length < 2) {
    plan.problems.push({ line: 0, message: 'The file has no rows below the header.' });
    return plan;
  }
  const columns = (sheet.rows[0] ?? []).map(header);
  for (const required of ['category', 'catalog_number', 'name']) {
    if (!columns.includes(required)) plan.problems.push({ line: 1, message: `Missing column "${required}".` });
  }
  if (plan.problems.length) return plan;
  const unknownColumns = columns.filter((c) => c && !(TEMPLATE_COLUMNS as readonly string[]).includes(c));
  if (unknownColumns.length) plan.problems.push({ line: 1, message: `Ignored columns: ${unknownColumns.join(', ')}.` });

  const maker = options.manufacturerKey;
  const seen = new Map<string, number>();
  const hasContents = columns.includes('contents');
  /** Whether the file has this column: a column left out keeps what each product has. */
  const has = (col: string) => columns.includes(col);
  /** Each catalog number in the file → the categories its rows give (for contents checks). */
  const inFile = new Map<string, Set<string>>();
  /** Products the dry run relabels, with the revision it saw. */
  const relabelSeen: Record<string, number> = {};
  if (hasContents) {
    for (const cells of sheet.rows.slice(1)) {
      const norm = normalizeCatalogNumber(text(cells[columns.indexOf('catalog_number')] ?? null));
      const cat = (text(cells[columns.indexOf('category')] ?? null) ?? '').toLowerCase().replace(/[\s-]+/g, '_');
      if (norm) inFile.set(norm, (inFile.get(norm) ?? new Set()).add(cat));
    }
  }
  sheet.rows.slice(1).forEach((cells, i) => {
    const line = i + 2;
    if (cells.every((c) => text(c) === null)) return;
    const get = (col: string) => cells[columns.indexOf(col)] ?? null;
    // The template's example row, left in by mistake.
    if (/^example/i.test(text(get('catalog_number')) ?? '')) return;
    const problems: string[] = [];
    const ref = (kind: RefKind, col: string) => {
      const value = text(get(col));
      if (!value) return null;
      const found = refs.resolve(kind, value, maker);
      if (!found)
        problems.push(
          `${col.replace('_', ' ')} "${value}" isn't in the built-in lists (or matches several entries; use its key)`,
        );
      return found?.key ?? null;
    };

    const category = (text(get('category')) ?? '').toLowerCase().replace(/[\s-]+/g, '_');
    if (!(CATEGORIES as readonly string[]).includes(category))
      problems.push(`category "${text(get('category')) ?? ''}" isn't one of ${CATEGORIES.join(', ')}`);
    const catalogNumber = text(get('catalog_number'));
    const catalogNorm = normalizeCatalogNumber(catalogNumber);
    if (!catalogNumber || !catalogNorm) problems.push('no catalog number');
    const name = text(get('name'));
    if (!name) problems.push('no name');
    const roadNumber = text(get('road_number'));
    const piecesRaw = text(get('pieces_per_pack'));
    const pieces = piecesRaw === null ? 1 : Number(piecesRaw);
    if (!Number.isInteger(pieces) || pieces < 1) problems.push(`pieces per pack "${piecesRaw}" isn't a whole number`);

    const date = releaseDate(get('release_date') ?? undefined);
    if (date === 'bad') problems.push(`release date "${text(get('release_date'))}" isn't YYYY, YYYY-MM or YYYY-MM-DD`);
    const currency = (text(get('msrp_currency')) ?? options.currency ?? 'USD').toUpperCase();
    const msrpText = text(get('msrp'));
    let msrpMinor: number | null = null;
    if (msrpText !== null) {
      const digits = digitsOf(currency);
      // The app's own reading of typed amounts ("27,95", "$1,299.00"); "TBD" or "-25" is a
      // problem, not 0 or 25 (pre-beta review 7g).
      const amount = digits === null ? undefined : parseAmountMinor(msrpText, digits, { round: true });
      if (digits === null) problems.push(`unknown currency "${currency}"`);
      else if (amount === undefined || amount === null || amount < 0)
        problems.push(`msrp "${msrpText}" isn't an amount`);
      else msrpMinor = amount;
    }
    const mark = text(get('reporting_mark'))?.toUpperCase() ?? null;
    // Same rule as the edit form (pre-beta review 7g).
    if (mark && !/^[A-Z][A-Z&]{0,5}$/.test(mark)) problems.push(`reporting mark "${mark}" isn't 1-6 letters`);
    const releaseLabel = text(get('release_label'));
    const release: Release | null =
      releaseLabel || (date && date !== 'bad') || msrpMinor !== null
        ? {
            label: releaseLabel,
            on: date && date !== 'bad' ? date.on : null,
            precision: date && date !== 'bad' ? date.precision : null,
            msrpMinor,
            msrpCurrency: msrpMinor === null ? null : currency,
            // Each release keeps the terms it was given under (Codex adversarial review
            // 2026-12-09, batch 8).
            licence: options.licence,
            credit: options.credit ?? null,
          }
        : null;

    const identifiers: ParsedRow['identifiers'] = [];
    const identifierKinds = IDENTIFIER_KINDS.filter((k) => has(k));
    for (const kind of identifierKinds) {
      for (const value of (text(get(kind)) ?? '')
        .split(/[|,;]/)
        .map((v) => v.trim())
        .filter(Boolean)) {
        const norm = kind === 'mfr_sku' ? normalizeCode(value) : normalizeBarcode(value);
        if (!norm) continue;
        if (kind !== 'mfr_sku' && !isValidGtin(value.replace(/\D/g, ''))) {
          problems.push(`${kind.toUpperCase()} "${value}" has a wrong check digit`);
          continue;
        }
        identifiers.push({ kind, value, value_norm: norm });
      }
    }

    let contents: ParsedRow['contents'];
    if (hasContents) {
      contents = [];
      for (const part of (text(get('contents')) ?? '')
        .split(/[;|\n]/)
        .map((v) => v.trim())
        .filter(Boolean)) {
        const m = /^(.*?)(?:\s*[x×*]\s*(\d+))?$/i.exec(part);
        const number = m?.[1]?.trim() ?? '';
        const quantity = m?.[2] ? Number(m[2]) : 1;
        const norm = normalizeCatalogNumber(number);
        if (!norm || !Number.isInteger(quantity) || quantity < 1) {
          problems.push(`contents "${part}" isn't a catalog number with an optional "x" count`);
          continue;
        }
        if (norm === catalogNorm) problems.push(`contents "${part}" is the product itself`);
        else if (contents.some((c) => c.catalogNorm === norm)) problems.push(`contents "${part}" is listed twice`);
        // Whether a track pack's pieces are track is checked once, after the upload's rows are
        // settled (isTrackAfter below): a row refused here mustn't count (Antigravity review U5).
        const cats = inFile.get(norm) ?? storedCategories(db, maker, norm);
        if (cats.size === 0) problems.push(`contents "${part}" isn't in this file or the catalog`);
        contents.push({ catalogNorm: norm, quantity });
      }
      // A variety pack is counted in whole packs: 1 "piece" each, as in RailTally.
      const piecesAfter = has('pieces_per_pack')
        ? pieces
        : ((findExisting(db, maker, catalogNorm ?? '', normalizeRoadNumber(roadNumber) ?? '')?.pieces_per_pack as
            | number
            | undefined) ?? 1);
      if (category === 'track' && contents.length > 0 && piecesAfter !== 1)
        problems.push('a track pack with contents has 1 piece per pack (its pieces are in contents)');
    }
    // No contents column: the stored pieces stay, so the same rules hold against them (Codex
    // adversarial review of 086178a).
    let keptContents: ParsedRow['keptContents'];
    if (!hasContents && catalogNorm) {
      const held = findExisting(db, maker, catalogNorm, normalizeRoadNumber(roadNumber) ?? '');
      const kept = held ? storedContentPieces(db, held.id) : [];
      if (held && kept.length > 0) {
        keptContents = kept.flatMap((k) =>
          k.norm !== null && k.road !== null && k.category !== null
            ? [{ catalogNorm: k.norm, roadNorm: k.road, category: k.category }]
            : [],
        );
        const piecesAfter = has('pieces_per_pack') ? pieces : (held.pieces_per_pack as number);
        if (category === 'track' && piecesAfter !== 1)
          problems.push('a track pack with contents has 1 piece per pack (its pieces are in contents)');
      }
    }

    const fields: ParsedRow['fields'] = {
      category,
      catalog_number: catalogNumber ?? '',
      catalog_number_norm: catalogNorm ?? '',
      name: name ?? '',
      road_number: roadNumber,
      road_number_norm: normalizeRoadNumber(roadNumber) ?? '',
      ...(has('scale') ? { scale_key: ref('scale', 'scale') } : {}),
      ...(has('road_name') ? { road_name_key: ref('road_name', 'road_name') } : {}),
      ...(has('reporting_mark') ? { reporting_mark: mark } : {}),
      ...(has('paint_scheme') ? { paint_scheme: text(get('paint_scheme')) } : {}),
      ...(has('car_type') ? { car_type_key: ref('car_type', 'car_type') } : {}),
      ...(has('prototype_model') ? { prototype_model_key: ref('prototype_model', 'prototype_model') } : {}),
      ...(has('product_line') ? { product_line_key: ref('product_line', 'product_line') } : {}),
      ...(has('track_system') ? { track_system_key: ref('track_system', 'track_system') } : {}),
      ...(has('pieces_per_pack') ? { pieces_per_pack: Number.isInteger(pieces) && pieces >= 1 ? pieces : 1 } : {}),
      ...(has('is_kit') ? { is_kit: yes(get('is_kit') ?? undefined) ? 1 : 0 } : {}),
      ...(has('discontinued') ? { discontinued: yes(get('discontinued') ?? undefined) ? 1 : 0 } : {}),
    };

    const naturalKey = `${fields.catalog_number_norm}|${fields.road_number_norm}`;
    const earlier = seen.get(naturalKey);
    if (earlier) problems.push(`same catalog and road number as line ${earlier}`);
    else seen.set(naturalKey, line);

    // A row matching a withdrawn product (no live one) is left out: the withdrawal may have been
    // for text that must not be public, and a routine re-upload of the same sheet would
    // otherwise publish it again under a new id (adversarial review 2026-12-09 #11).
    if (!problems.length && !findExisting(db, maker, fields.catalog_number_norm, fields.road_number_norm)) {
      const gone = findWithdrawn(db, maker, fields.catalog_number_norm, fields.road_number_norm);
      if (gone) problems.push(withdrawnProblem(gone));
    }
    if (!problems.length) {
      const held = findExisting(db, maker, fields.catalog_number_norm, fields.road_number_norm);
      if (held && !mayReplace(held, options)) {
        problems.push(
          `already in the catalog from the manufacturer's own list (${held.credit ?? 'no credit line'}), which a community list doesn't replace`,
        );
      } else if (held && relabels(held, options)) relabelSeen[held.id] = held.revision;
    }

    if (problems.length) {
      plan.problems.push({ line, message: problems.join('; ') });
      return;
    }
    const row: ParsedRow = {
      line,
      fields,
      release,
      identifiers,
      identifierKinds,
      releaseColumns: { date: has('release_date'), msrp: has('msrp') },
      ...(contents ? { contents } : {}),
      ...(keptContents ? { keptContents } : {}),
    };
    const held = findExisting(db, maker, fields.catalog_number_norm, fields.road_number_norm);
    const kept = held ? keptUnderOtherTerms(db, held, row, options) : null;
    if (kept?.columns.length) {
      plan.problems.push({ line, message: otherTermsProblem(kept) });
      return;
    }
    plan.rows.push(row);

    const entry: PlanEntry = { line, catalogNumber: fields.catalog_number, roadNumber, name: fields.name };
    const existing = findExisting(db, maker, fields.catalog_number_norm, fields.road_number_norm);
    if (!existing) {
      plan.new.push(entry);
      return;
    }
    const changes = diff(db, existing, row, options);
    entry.productId = existing.id;
    if (Object.keys(changes).length) plan.changed.push({ ...entry, changes });
    else plan.unchanged.push(entry);
  });
  // A track pack holds only track, as the catalog will be after Publish: the rows that survive,
  // plus stored products they don't replace (a manufacturer's product this list may not replace
  // stays as it is). This, the missing-contents check and the checks between packs and their
  // pieces (loops, packs inside packs, pieces of track packs) repeat together until none drops a
  // row: a dropped pack keeps its stored links, which the others must see (Codex reviews of
  // 10d8d6f, 0b0f1d3, 8c39b02, and of the part 1 fixes, F1).
  const storedVariants = new Map<string, { category: string; road_number_norm: string }[]>();
  const stored = (norm: string) => {
    let list = storedVariants.get(norm);
    if (!list) {
      list = db
        .prepare(
          "SELECT category, road_number_norm FROM products WHERE manufacturer_key = ? AND catalog_number_norm = ? AND status = 'published'",
        )
        .all(maker, norm) as { category: string; road_number_norm: string }[];
      storedVariants.set(norm, list);
    }
    return list;
  };
  for (;;) {
    const start = plan.rows.length;
    refuseContentLoops(db, maker, plan);
    refusePacksInPacks(db, maker, plan);
    refusePiecesLeavingTrack(db, maker, plan);
    const byNorm = new Map<string, ParsedRow[]>();
    for (const r of plan.rows) {
      const list = byNorm.get(r.fields.catalog_number_norm);
      if (list) list.push(r);
      else byNorm.set(r.fields.catalog_number_norm, [r]);
    }
    const trackAfter = new Map<string, boolean>();
    const isTrackAfter = (norm: string) => {
      let ok = trackAfter.get(norm);
      if (ok === undefined) {
        const rows = byNorm.get(norm) ?? [];
        const replaced = new Set(rows.map((r) => r.fields.road_number_norm));
        ok =
          rows.every((r) => r.fields.category === 'track') &&
          stored(norm).every((p) => replaced.has(p.road_number_norm) || p.category === 'track');
        trackAfter.set(norm, ok);
      }
      return ok;
    };
    // Kept links point at one product each: its category after Publish is its row's, if any.
    const keptIsTrack = (k: NonNullable<ParsedRow['keptContents']>[number]) =>
      (byNorm.get(k.catalogNorm)?.find((r) => r.fields.road_number_norm === k.roadNorm)?.fields.category ??
        k.category) === 'track';
    const bad = plan.rows.filter(
      (r) =>
        r.fields.category === 'track' &&
        (r.contents
          ? r.contents.some((c) => !isTrackAfter(c.catalogNorm))
          : (r.keptContents ?? []).some((k) => !keptIsTrack(k))),
    );
    for (const r of bad)
      plan.problems.push({ line: r.line, message: "contents name a product that won't be track after this upload" });
    dropLines(plan, new Set(bad.map((r) => r.line)));
    dropRowsWithMissingContents(db, maker, plan);
    if (plan.rows.length === start) break;
  }
  // Publish relabels only what the dry run showed and kept (Codex review of 0b0f1d3).
  if (options.source === 'community' && options.relabel) {
    const shown = new Set([...plan.changed, ...plan.unchanged].map((e) => e.productId));
    plan.options = {
      ...plan.options,
      relabelOnly:
        options.relabelOnly ?? Object.fromEntries(Object.entries(relabelSeen).filter(([id]) => shown.has(id))),
    };
  }
  return plan;
}

/**
 * A pack can't hold itself, however far down (A holds B, B holds A). The graph checked is the
 * catalog as it will be after Publish: each row's contents, plus the stored links of products
 * whose contents this file doesn't give. A row whose contents lead back to it is left out
 * (Antigravity review K5).
 */
function refuseContentLoops(db: CatalogDb, maker: string, plan: UploadPlan): void {
  const withContents = plan.rows.filter((r) => r.contents);
  if (withContents.length === 0) return;
  const given = new Set(withContents.map((r) => `${r.fields.catalog_number_norm}\u0000${r.fields.road_number_norm}`));
  const links = new Map<string, Set<string>>();
  const link = (from: string, to: string) => {
    const set = links.get(from);
    if (set) set.add(to);
    else links.set(from, new Set([to]));
  };
  const stored = db
    .prepare(
      `SELECT p.catalog_number_norm AS parent, p.road_number_norm AS road, k.catalog_number_norm AS child
         FROM product_contents c JOIN products p ON p.id = c.parent_id JOIN products k ON k.id = c.child_id
        WHERE p.manufacturer_key = ? AND k.manufacturer_key = ? AND p.status <> 'withdrawn' AND k.status <> 'withdrawn'
          AND k.catalog_number_norm <> ''`,
    )
    .all(maker, maker) as { parent: string; road: string; child: string }[];
  for (const s of stored) if (!given.has(`${s.parent}\u0000${s.road}`)) link(s.parent, s.child);
  for (const r of withContents) for (const c of r.contents ?? []) link(r.fields.catalog_number_norm, c.catalogNorm);
  /** Whether `start` can be reached again from its own pieces. */
  const loops = (start: string) => {
    const seen = new Set<string>();
    const stack = [...(links.get(start) ?? [])];
    while (stack.length > 0) {
      const at = stack.pop() as string;
      if (at === start) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      stack.push(...(links.get(at) ?? []));
    }
    return false;
  };
  const bad = withContents.filter((r) => loops(r.fields.catalog_number_norm));
  for (const r of bad)
    plan.problems.push({ line: r.line, message: 'contents lead back to this product (a pack can’t hold itself)' });
  dropLines(plan, new Set(bad.map((r) => r.line)));
}

// A stored pack's contents for these checks: unlinked pieces (described by name) count, withdrawn
// ones don't (Codex review of V4, H4).
/** Why a pack inside a pack is refused (the maintainer, 2026-12-15; data-model §13). */
export const NO_PACKS_IN_PACKS = 'a pack or set can’t hold another pack or set';

/**
 * Packs inside packs aren't allowed (the maintainer, 2026-12-15, Antigravity review K1):
 * RailTally copies only one level of contents. A row's pieces can't have contents of their own
 * after Publish, and a row can't take contents while a stored pack it doesn't replace holds it.
 */
function refusePacksInPacks(db: CatalogDb, maker: string, plan: UploadPlan): void {
  const key = (norm: string, road: string) => `${norm}\u0000${road}`;
  const given = new Map<string, ParsedRow>();
  for (const r of plan.rows) if (r.contents) given.set(key(r.fields.catalog_number_norm, r.fields.road_number_norm), r);
  const stored = db.prepare(
    `SELECT p.road_number_norm AS road, (SELECT count(*) FROM product_contents c LEFT JOIN products k ON k.id = c.child_id
         WHERE c.parent_id = p.id AND (c.child_id IS NULL OR k.status <> 'withdrawn')) AS n
       FROM products p WHERE p.manufacturer_key = ? AND p.catalog_number_norm = ? AND p.status <> 'withdrawn'`,
  );
  /** Whether a product with this catalog number will hold anything after Publish. */
  const holdsAfter = (norm: string) =>
    plan.rows.some((r) => r.fields.catalog_number_norm === norm && (r.contents?.length ?? 0) > 0) ||
    (stored.all(maker, norm) as { road: string; n: number }[]).some((p) => p.n > 0 && !given.has(key(norm, p.road)));
  const holders = db.prepare(
    `SELECT p.catalog_number_norm AS norm, p.road_number_norm AS road
       FROM product_contents c JOIN products p ON p.id = c.parent_id JOIN products k ON k.id = c.child_id
      WHERE k.manufacturer_key = ? AND k.catalog_number_norm = ? AND p.status <> 'withdrawn' AND k.status <> 'withdrawn'`,
  );
  const bad = plan.rows.filter((r) => {
    if (!r.contents?.length) return false;
    if (r.contents.some((c) => holdsAfter(c.catalogNorm))) return true;
    // Held by a stored pack this file leaves as it is (one given new contents is checked above).
    return (holders.all(maker, r.fields.catalog_number_norm) as { norm: string; road: string }[]).some(
      (h) => !given.has(key(h.norm, h.road)),
    );
  });
  for (const r of bad) plan.problems.push({ line: r.line, message: NO_PACKS_IN_PACKS });
  dropLines(plan, new Set(bad.map((r) => r.line)));
}

/**
 * A product a stored track pack holds stays track, unless this file gives that pack new
 * contents (RailTally refuses a track pack holding anything else: Antigravity review K6).
 */
function refusePiecesLeavingTrack(db: CatalogDb, maker: string, plan: UploadPlan): void {
  const given = new Set(
    plan.rows.filter((r) => r.contents).map((r) => `${r.fields.catalog_number_norm}\u0000${r.fields.road_number_norm}`),
  );
  const holders = db.prepare(
    `SELECT p.catalog_number AS number, p.catalog_number_norm AS norm, p.road_number_norm AS road
       FROM product_contents c JOIN products p ON p.id = c.parent_id
      WHERE c.child_id = ? AND p.category = 'track' AND p.status <> 'withdrawn'`,
  );
  const bad: { line: number; number: string }[] = [];
  for (const r of plan.rows) {
    if (r.fields.category === 'track') continue;
    const held = findExisting(db, maker, r.fields.catalog_number_norm, r.fields.road_number_norm);
    if (!held) continue;
    const packs = holders.all(held.id) as { number: string; norm: string; road: string }[];
    const keeps = packs.find((p) => !given.has(`${p.norm}\u0000${p.road}`));
    if (keeps) bad.push({ line: r.line, number: keeps.number });
  }
  for (const b of bad)
    plan.problems.push({ line: b.line, message: `track pack ${b.number} holds it, so it stays track` });
  dropLines(plan, new Set(bad.map((b) => b.line)));
}

/** Takes rows out of every list of the plan (their problems are already listed). */
function dropLines(plan: UploadPlan, lines: Set<number>): void {
  if (lines.size === 0) return;
  plan.rows = plan.rows.filter((r) => !lines.has(r.line));
  plan.new = plan.new.filter((e) => !lines.has(e.line));
  plan.changed = plan.changed.filter((e) => !lines.has(e.line));
  plan.unchanged = plan.unchanged.filter((e) => !lines.has(e.line));
}

/**
 * A pack's contents must name rows that will be published or products already published. A
 * row with problems is left out, so a pack naming it is left out too (and so on), rather than
 * losing contents on Publish (Codex review of 0629626).
 */
function dropRowsWithMissingContents(db: CatalogDb, maker: string, plan: UploadPlan): void {
  const push = <T>(map: Map<string, T[]>, key: string, value: T) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  /** Rows still in the upload per catalog number. */
  const left = new Map<string, number>();
  for (const r of plan.rows) left.set(r.fields.catalog_number_norm, (left.get(r.fields.catalog_number_norm) ?? 0) + 1);
  /** Rows naming a catalog number (reverse links), so a dropped row is followed once. */
  const namedBy = new Map<string, ParsedRow[]>();
  for (const r of plan.rows) for (const c of r.contents ?? []) push(namedBy, c.catalogNorm, r);
  const published = new Map<string, boolean>();
  const isPublished = (norm: string) => {
    if (!published.has(norm)) published.set(norm, storedCategories(db, maker, norm).size > 0);
    return published.get(norm) as boolean;
  };
  const missing = (norm: string) => (left.get(norm) ?? 0) === 0 && !isPublished(norm);
  const dropped = new Set<ParsedRow>();
  const queue = [...namedBy.keys()].filter(missing);
  while (queue.length > 0) {
    const norm = queue.pop() as string;
    for (const r of namedBy.get(norm) ?? []) {
      if (dropped.has(r)) continue;
      dropped.add(r);
      plan.problems.push({
        line: r.line,
        message: 'contents name a product that is left out of this upload (fix its row) and not in the catalog',
      });
      const own = r.fields.catalog_number_norm;
      left.set(own, (left.get(own) ?? 1) - 1);
      if (missing(own)) queue.push(own);
    }
  }
  dropLines(plan, new Set([...dropped].map((r) => r.line)));
}

interface ExistingRow extends Record<string, unknown> {
  id: string;
  status: string;
  revision: number;
  releases: string;
  licence: string;
  credit: string | null;
  source: string;
}

const snakeCase = (field: string) => field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * A community list never replaces a manufacturer's own data (or relicenses it as CC0). The one
 * exception is our own list uploaded before as the manufacturer's by mistake, relabelled on
 * purpose (`relabel`) with the same credit line (the maintainer, 2026-12-14: the Kato track went in as the
 * manufacturer's). Checked in the dry run and again inside Publish's transaction.
 */
function mayReplace(held: ExistingRow, options: UploadOptions): boolean {
  if (options.source !== 'community' || held.source !== 'manufacturer') return true;
  if (!(options.relabel === true && !!options.credit && held.credit === options.credit)) return false;
  return !options.relabelOnly || options.relabelOnly[held.id] === held.revision;
}

/** A manufacturer-labelled product this community upload relabels. */
const relabels = (held: ExistingRow, options: UploadOptions) =>
  options.source === 'community' && held.source === 'manufacturer';

function findExisting(db: CatalogDb, maker: string, catalogNorm: string, roadNorm: string): ExistingRow | null {
  return (
    (db
      .prepare(
        "SELECT * FROM products WHERE manufacturer_key = ? AND catalog_number_norm = ? AND road_number_norm = ? AND status <> 'withdrawn'",
      )
      .get(maker, catalogNorm, roadNorm) as ExistingRow | undefined) ?? null
  );
}

/** A withdrawn product with this natural key, if any (the newest). */
function findWithdrawn(db: CatalogDb, maker: string, catalogNorm: string, roadNorm: string): string | null {
  const row = db
    .prepare(
      "SELECT id FROM products WHERE manufacturer_key = ? AND catalog_number_norm = ? AND road_number_norm = ? AND status = 'withdrawn' ORDER BY updated_at DESC LIMIT 1",
    )
    .get(maker, catalogNorm, roadNorm) as { id: string } | undefined;
  return row?.id ?? null;
}

const withdrawnProblem = (id: string) =>
  `matches withdrawn product ${id}, so it is left out (add it by hand if it should come back)`;

const sameRelease = (a: Release, b: Release) =>
  a.label === b.label && a.on === b.on && a.msrpMinor === b.msrpMinor && a.msrpCurrency === b.msrpCurrency;

/**
 * A product's stored releases, each with its own terms: one stored before releases kept them
 * takes the product's current licence and credit, before an upload under other terms changes
 * the product's (Codex adversarial review 2026-12-09, batch 8).
 */
function storedReleases(existing: ExistingRow): Release[] {
  return (JSON.parse(existing.releases) as Release[]).map((r) => ({
    ...r,
    licence: r.licence ?? (existing.licence as Licence),
    credit: r.credit === undefined ? existing.credit : r.credit,
  }));
}

/** The stored release a release row updates: same label, or same date when unlabelled (-1: none). */
const matchedRelease = (existing: Release[], release: Release) =>
  existing.findIndex((r) => (release.label ? r.label === release.label : r.on === release.on && !r.label));

/** A stored release updated by a release row: columns the file leaves out keep their values. */
const patchedRelease = (held: Release, release: Release, columns: ParsedRow['releaseColumns']): Release => ({
  ...release,
  ...(columns.date ? {} : { on: held.on, precision: held.precision }),
  ...(columns.msrp ? {} : { msrpMinor: held.msrpMinor, msrpCurrency: held.msrpCurrency }),
});

/**
 * The releases after this upload: a new release is added, an identical one isn't repeated. The
 * same release with corrected details (same label, or same date when unlabelled) is updated; a
 * date or price column left out of the file keeps what that release has (Codex adversarial
 * review of 086178a).
 */
function mergedReleases(
  existing: Release[],
  release: Release | null,
  columns: ParsedRow['releaseColumns'] = { date: true, msrp: true },
): Release[] {
  if (!release) return existing;
  const i = matchedRelease(existing, release);
  const held = existing[i];
  if (held) {
    const next = patchedRelease(held, release, columns);
    if (sameRelease(held, next)) return existing;
    return existing.map((r, j) => (j === i ? next : r));
  }
  if (existing.some((r) => sameRelease(r, release))) return existing;
  return [...existing, release];
}

function diff(
  db: CatalogDb,
  existing: ExistingRow,
  row: ParsedRow,
  options: UploadOptions,
): Record<string, [unknown, unknown]> {
  const { fields, release, identifiers, identifierKinds, contents } = row;
  const changes: Record<string, [unknown, unknown]> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (existing[key] !== value) changes[key] = [existing[key], value];
  }
  // Compared with the stored releases' terms filled in, so an unchanged sheet leaves products
  // stored before releases kept their terms unchanged (Antigravity review of 97f46d0).
  const releases = storedReleases(existing);
  const after = mergedReleases(releases, release, row.releaseColumns);
  if (JSON.stringify(after) !== JSON.stringify(releases)) changes.releases = [releases, after];
  if (existing.licence !== options.licence) changes.licence = [existing.licence, options.licence];
  const credit = options.credit ?? null;
  if (existing.credit !== credit) changes.credit = [existing.credit, credit];
  const source = options.source ?? 'manufacturer';
  if (existing.source !== source) changes.source = [existing.source, source];
  // Only the kinds the file has columns for (a left-out column keeps its codes).
  const before = (
    db.prepare('SELECT kind, value_norm FROM product_identifiers WHERE product_id = ?').all(existing.id) as {
      kind: string;
      value_norm: string;
    }[]
  )
    .filter((r) => identifierKinds.includes(r.kind))
    .map((r) => `${r.kind}:${r.value_norm}`)
    .sort();
  const now = identifiers.map((r) => `${r.kind}:${r.value_norm}`).sort();
  if (JSON.stringify(before) !== JSON.stringify(now)) changes.identifiers = [before, now];
  if (contents) {
    const had = storedContents(db, existing.id);
    const will = contents.map((c) => `${c.catalogNorm} x${c.quantity}`).sort();
    if (JSON.stringify(had) !== JSON.stringify(will)) changes.contents = [had, will];
  }
  return changes;
}

/** The categories of this maker's live products with that catalog number. */
function storedCategories(db: CatalogDb, maker: string, catalogNorm: string): Set<string> {
  const rows = db
    .prepare(
      "SELECT DISTINCT category FROM products WHERE manufacturer_key = ? AND catalog_number_norm = ? AND status = 'published'",
    )
    .all(maker, catalogNorm) as { category: string }[];
  return new Set(rows.map((r) => r.category));
}

/** A product's contents as "number xN", sorted (described pieces by name). */
function storedContents(db: CatalogDb, productId: string): string[] {
  const rows = db
    .prepare(
      'SELECT p.catalog_number_norm AS norm, c.name, c.quantity FROM product_contents c LEFT JOIN products p ON p.id = c.child_id WHERE c.parent_id = ?',
    )
    .all(productId) as { norm: string | null; name: string | null; quantity: number }[];
  return rows.map((r) => `${r.norm ?? r.name ?? ''} x${r.quantity}`).sort();
}

/** A product's stored pieces: the catalog number of each linked product (null for a described one). */
function storedContentPieces(
  db: CatalogDb,
  productId: string,
): { norm: string | null; road: string | null; category: string | null }[] {
  return db
    .prepare(
      // A withdrawn piece is no longer shown through the pack, so it doesn't count (Antigravity V4).
      "SELECT p.catalog_number_norm AS norm, p.road_number_norm AS road, p.category FROM product_contents c LEFT JOIN products p ON p.id = c.child_id WHERE c.parent_id = ? AND (c.child_id IS NULL OR p.status <> 'withdrawn')",
    )
    .all(productId) as { norm: string | null; road: string | null; category: string | null }[];
}

/** The optional product columns, by file column, with the value that counts as empty. */
const OPTIONAL_FIELDS: [column: string, key: keyof ParsedRow['fields'], empty: unknown][] = [
  ['scale', 'scale_key', null],
  ['road_name', 'road_name_key', null],
  ['reporting_mark', 'reporting_mark', null],
  ['paint_scheme', 'paint_scheme', null],
  ['car_type', 'car_type_key', null],
  ['prototype_model', 'prototype_model_key', null],
  ['product_line', 'product_line_key', null],
  ['track_system', 'track_system_key', null],
  ['pieces_per_pack', 'pieces_per_pack', 1],
  ['is_kit', 'is_kit', 0],
  ['discontinued', 'discontinued', 0],
];

/**
 * Columns this row leaves out that would keep facts published under other terms. A left-out
 * column keeps what the product has, but the product's licence and credit are the new list's, so
 * facts given under another licence or credit line would be passed on under the wrong ones (Codex
 * adversarial review of 086178a). Public-domain facts (CC0) may go on under any terms, and a
 * relabel is our own data. Releases keep their own terms, so release columns don't count.
 */
function keptUnderOtherTerms(
  db: CatalogDb,
  existing: ExistingRow,
  row: ParsedRow,
  options: UploadOptions,
): { columns: string[]; terms: string } {
  const none = { columns: [], terms: '' };
  // A relabel is our own data at product level; a release inside it can still carry other
  // terms, so the release check below still runs (Antigravity review V3).
  const relabel = relabels(existing, options);
  const credit = options.credit ?? null;
  const other = (licence: unknown, was: unknown) =>
    licence !== 'CC0-1.0' && (licence !== options.licence || (was ?? null) !== credit);
  const described = (licence: unknown, was: unknown) => `${String(licence)}${was ? `, credit "${String(was)}"` : ''}`;
  if (!relabel && other(existing.licence, existing.credit)) {
    const columns = OPTIONAL_FIELDS.filter(
      ([, key, empty]) => !(key in row.fields) && existing[key] !== empty && existing[key] !== undefined,
    ).map(([column]) => column);
    const kinds = new Set(
      (
        db.prepare('SELECT DISTINCT kind FROM product_identifiers WHERE product_id = ?').all(existing.id) as {
          kind: string;
        }[]
      ).map((r) => r.kind),
    );
    for (const kind of IDENTIFIER_KINDS) if (kinds.has(kind) && !row.identifierKinds.includes(kind)) columns.push(kind);
    if (!row.contents && storedContentPieces(db, existing.id).length) columns.push('contents');
    if (columns.length) return { columns, terms: described(existing.licence, existing.credit) };
  }
  // A release row updates a stored release: what it keeps of that release takes the new terms
  // too, so the same rule holds for its date and price (Codex review of 065b476).
  if (row.release) {
    const releases = storedReleases(existing);
    const held = releases[matchedRelease(releases, row.release)];
    // An identical release is kept as it is, with its own terms (Codex review of f364beb).
    if (
      held &&
      other(held.licence, held.credit) &&
      // A release of the list being relabelled (its own credit line) is ours too.
      !(relabel && (held.credit ?? null) === credit) &&
      !sameRelease(held, patchedRelease(held, row.release, row.releaseColumns))
    ) {
      const columns: string[] = [];
      if (!row.releaseColumns.date && held.on !== null) columns.push('release_date');
      if (!row.releaseColumns.msrp && held.msrpMinor !== null) columns.push('msrp');
      if (columns.length) return { columns, terms: described(held.licence, held.credit) };
    }
  }
  return none;
}

/** Whether the stored contents would go on under other terms if this row's weren't written. */
const keepsContentsUnderOtherTerms = (db: CatalogDb, existing: ExistingRow, row: ParsedRow, options: UploadOptions) =>
  keptUnderOtherTerms(db, existing, { ...row, contents: undefined }, options).columns.includes('contents');

function otherTermsProblem(kept: { columns: string[]; terms: string }): string {
  return `published before under other terms (${kept.terms}): a list under new terms must include every column this product has data in (missing: ${kept.columns.join(', ')})`;
}

/**
 * Whether this row's contents will be written once Publish's first pass is done: every piece
 * found (stored, or a row of this upload that will be written) and a track pack's pieces all
 * track as the catalog will be (Codex review of f364beb). Used before a pack takes new terms.
 */
function contentsWillApply(
  db: CatalogDb,
  plan: UploadPlan,
  row: ParsedRow,
  byNorm: Map<string, ParsedRow[]>,
  queued: readonly string[] = [],
  refused: ReadonlySet<string> = new Set(),
): boolean {
  if (!row.contents) return true;
  const maker = plan.options.manufacturerKey;
  return row.contents.every((c) => {
    const rows = (byNorm.get(c.catalogNorm) ?? []).filter((r) => {
      // A piece row Publish refuses (already, or because of terms changed since the dry run)
      // isn't written: its stored product counts instead (Antigravity review V1).
      if (refused.has(`${r.fields.catalog_number_norm}\u0000${r.fields.road_number_norm}`)) return false;
      const held = findExisting(db, maker, r.fields.catalog_number_norm, r.fields.road_number_norm);
      if (!held) return !findWithdrawn(db, maker, r.fields.catalog_number_norm, r.fields.road_number_norm);
      if (!mayReplace(held, plan.options)) return false;
      if (keptUnderOtherTerms(db, held, r, plan.options).columns.length) return false;
      // A product waiting for list entries goes public only if this row changes it and gives
      // every entry it waits for (Codex review of 1f3c6da).
      if (held.status !== 'needs_reference') return true;
      // Already written by this Publish (listed earlier in the file): its stored fields are final.
      if (queued.includes(held.id))
        return waitingEntries(db, held.id).every(({ field }) => held[snakeCase(field)] != null);
      const after = (key: string) => (key in r.fields ? (r.fields as Record<string, unknown>)[key] : held[key]);
      return (
        Object.keys(diff(db, held, r, plan.options)).length > 0 &&
        waitingEntries(db, held.id).every(({ field }) => after(snakeCase(field)) != null)
      );
    });
    const replaced = new Set(rows.map((r) => r.fields.road_number_norm));
    const stored = db
      .prepare(
        "SELECT category, road_number_norm FROM products WHERE manufacturer_key = ? AND catalog_number_norm = ? AND status = 'published'",
      )
      .all(maker, c.catalogNorm) as { category: string; road_number_norm: string }[];
    if (rows.length === 0 && stored.length === 0) return false;
    return (
      row.fields.category !== 'track' ||
      (rows.every((r) => r.fields.category === 'track') &&
        stored.every((p) => replaced.has(p.road_number_norm) || p.category === 'track'))
    );
  });
}

/**
 * Whether Publish can write this row's contents now: every piece found, and a track pack's pieces
 * all track. When not, the stored contents stay.
 */
function contentsApply(db: CatalogDb, maker: string, row: ParsedRow): boolean {
  if (!row.contents) return true;
  if (row.contents.some((c) => findByCatalog(db, maker, c.catalogNorm) === null)) return false;
  return (
    row.fields.category !== 'track' ||
    row.contents.every((c) => [...storedCategories(db, maker, c.catalogNorm)].every((x) => x === 'track'))
  );
}

/** This maker's live product with that catalog number: the one without a road number first. */
function findByCatalog(db: CatalogDb, maker: string, catalogNorm: string): string | null {
  const row = db
    .prepare(
      "SELECT id FROM products WHERE manufacturer_key = ? AND catalog_number_norm = ? AND status = 'published' ORDER BY road_number_norm <> '', created_at LIMIT 1",
    )
    .get(maker, catalogNorm) as { id: string } | undefined;
  return row?.id ?? null;
}

/** The normalized words a product is found by (name, numbers, road name and mark, paint). */
export function searchText(
  fields: Pick<
    ParsedRow['fields'],
    'name' | 'catalog_number' | 'road_number' | 'reporting_mark' | 'paint_scheme' | 'road_name_key'
  >,
  refs: References,
): string {
  const road = fields.road_name_key ? refs.get('road_name', fields.road_name_key) : null;
  return [
    fields.name,
    fields.catalog_number,
    fields.road_number,
    fields.reporting_mark,
    fields.paint_scheme,
    road?.name,
    road?.mark,
  ]
    .map((v) => normalizeCode(v) ?? '')
    .filter(Boolean)
    .join(' ');
}

export interface ApplyResult {
  uploadId: string;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
}

/** Writes a plan made by planUpload. Rows with problems are skipped (they're in the plan). */
export function applyUpload(db: CatalogDb, refs: References, plan: UploadPlan): ApplyResult {
  const { options } = plan;
  const fatal = plan.problems.some((p) => p.line <= 1 && !p.message.startsWith('Ignored columns'));
  if (fatal) throw new Error(`The upload can't be applied: ${plan.problems.map((p) => p.message).join(' ')}`);
  const now = Date.now();
  const credit = options.credit ?? null;
  return db.transaction((): ApplyResult => {
    const uploadId = newId();
    db.prepare(
      'INSERT INTO uploads (id, manufacturer_key, uploaded_by, file_name, licence, credit, permission, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      uploadId,
      options.manufacturerKey,
      options.uploadedBy,
      options.fileName,
      options.licence,
      credit,
      options.permission,
      now,
    );
    let created = 0;
    let updated = 0;
    const waitingUpdated: string[] = [];
    const madeIds = new Set<string>();
    let unchanged = 0;
    const setIdentifiers = (productId: string, identifiers: ParsedRow['identifiers'], kinds: readonly string[]) => {
      // Only the kinds the file has columns for: the others keep their stored codes.
      const drop = db.prepare('DELETE FROM product_identifiers WHERE product_id = ? AND kind = ?');
      for (const kind of kinds) drop.run(productId, kind);
      const insert = db.prepare(
        'INSERT INTO product_identifiers (id, product_id, kind, value, value_norm) VALUES (?, ?, ?, ?, ?)',
      );
      for (const r of identifiers) insert.run(newId(), productId, r.kind, r.value, r.value_norm);
    };
    let withdrawnSince = 0;
    const refusedSince = new Set<string>();
    /** Packs taking new terms with new contents: their contents must be written (see below). */
    const newTerms = new Set<string>();
    let byNormCache: Map<string, ParsedRow[]> | undefined;
    /** The file's rows by catalog number, made once when first needed. */
    const rowsByNorm = () => {
      if (!byNormCache) {
        byNormCache = new Map();
        for (const r of plan.rows) {
          const list = byNormCache.get(r.fields.catalog_number_norm);
          if (list) list.push(r);
          else byNormCache.set(r.fields.catalog_number_norm, [r]);
        }
      }
      return byNormCache;
    };
    /** Products this upload changed: the packs holding them change too (one walk, below). */
    const changedIds: string[] = [];
    for (const row of plan.rows) {
      const f = row.fields;
      const existing = findExisting(db, options.manufacturerKey, f.catalog_number_norm, f.road_number_norm);
      // Withdrawn between the dry run and now: still left out.
      if (!existing && findWithdrawn(db, options.manufacturerKey, f.catalog_number_norm, f.road_number_norm)) {
        withdrawnSince++;
        continue;
      }
      // A manufacturer's list published since the dry run: a community list leaves it alone.
      // Terms changed since the dry run so that left-out columns would keep facts under other terms.
      // Contents that can't be written now would leave the old ones under the new terms (Codex
      // review of 065b476).
      if (
        existing &&
        (!mayReplace(existing, options) ||
          keptUnderOtherTerms(db, existing, row, options).columns.length ||
          (row.contents &&
            keepsContentsUnderOtherTerms(db, existing, row, options) &&
            !contentsWillApply(db, plan, row, rowsByNorm(), waitingUpdated, refusedSince)))
      ) {
        refusedSince.add(f.catalog_number_norm + '\u0000' + f.road_number_norm);
        continue;
      }
      if (existing && row.contents && keepsContentsUnderOtherTerms(db, existing, row, options))
        newTerms.add(existing.id);
      if (!existing) {
        const id = newId();
        madeIds.add(id);
        const cols = {
          id,
          ...f,
          manufacturer_key: options.manufacturerKey,
          releases: JSON.stringify(row.release ? [row.release] : []),
          source: options.source ?? 'manufacturer',
          licence: options.licence,
          credit,
          upload_id: uploadId,
          search_norm: searchText(f, refs),
          created_at: now,
          updated_at: now,
        };
        const keys = Object.keys(cols);
        db.prepare(`INSERT INTO products (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(
          ...Object.values(cols),
        );
        setIdentifiers(id, row.identifiers, row.identifierKinds);
        created++;
        continue;
      }
      const changes = diff(db, existing, row, options);
      if (!Object.keys(changes).length) {
        unchanged++;
        continue;
      }
      const releases = mergedReleases(storedReleases(existing), row.release, row.releaseColumns);
      const cols = {
        ...f,
        releases: JSON.stringify(releases),
        source: options.source ?? 'manufacturer',
        licence: options.licence,
        credit,
        upload_id: uploadId,
        // Left-out columns keep their stored values, so the search text uses those.
        search_norm: searchText(
          {
            road_name_key: existing.road_name_key as string | null,
            reporting_mark: existing.reporting_mark as string | null,
            paint_scheme: existing.paint_scheme as string | null,
            ...f,
          },
          refs,
        ),
        revision: existing.revision + 1,
        updated_at: now,
        // Changed by staff's upload, not by a contributor (§6.8).
        edited_at: now,
        edited_by_key_id: null,
      };
      db.prepare(
        `UPDATE products SET ${Object.keys(cols)
          .map((k) => `${k} = ?`)
          .join(', ')} WHERE id = ?`,
      ).run(...Object.values(cols), existing.id);
      setIdentifiers(existing.id, row.identifiers, row.identifierKinds);
      changedIds.push(existing.id);
      if (existing.status === 'needs_reference') waitingUpdated.push(existing.id);
      updated++;
    }
    // A product sent by an install that waited for list entries goes public once the
    // manufacturer's file gives every entry it waited for (S2 gap, closed 2026-12-12). Made
    // public before the contents, so a pack in this file finds it as a piece; its approvals take
    // their snapshot after the contents, so they hold them (Codex reviews of 5315b80, be91a86).
    const nowPublic: string[] = [];
    for (const id of waitingUpdated) {
      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as Record<string, unknown>;
      if (!waitingEntries(db, id).every(({ field }) => product[snakeCase(field)] != null)) continue;
      db.prepare("UPDATE products SET status = 'published' WHERE id = ?").run(id);
      nowPublic.push(id);
    }
    // Contents last, once every product of the file is in (they name each other).
    const insertContent = db.prepare(
      'INSERT INTO product_contents (id, parent_id, child_id, quantity) VALUES (?, ?, ?, ?)',
    );
    for (const row of plan.rows) {
      if (!row.contents) continue;
      const f = row.fields;
      if (refusedSince.has(f.catalog_number_norm + '\u0000' + f.road_number_norm)) continue;
      const parent = findExisting(db, options.manufacturerKey, f.catalog_number_norm, f.road_number_norm);
      if (!parent) continue; // withdrawn meanwhile
      // Every piece is found first: if one went away since the dry run, the stored contents stay.
      // As written now: a piece kept from a manufacturer's list since the dry run may not be
      // track, and a track pack keeps its stored contents then (Codex review of 0b0f1d3).
      if (!contentsApply(db, options.manufacturerKey, row)) {
        // Checked before the pack took new terms; if the catalog moved under us anyway, stop
        // rather than leave its old contents under the new terms.
        if (newTerms.has(parent.id))
          throw new Error('The catalog changed while publishing. Nothing was written: run the dry run again.');
        continue;
      }
      const children = row.contents.map((c) => findByCatalog(db, options.manufacturerKey, c.catalogNorm));
      const links = (list: { child: unknown; quantity: number }[]) =>
        list
          .map((l) => `${String(l.child)}\u0000${l.quantity}`)
          .sort()
          .join('\n');
      const before = db
        .prepare('SELECT child_id AS child, quantity FROM product_contents WHERE parent_id = ?')
        .all(parent.id) as { child: string; quantity: number }[];
      const after = row.contents.map((c, i) => ({ child: children[i], quantity: c.quantity }));
      db.prepare('DELETE FROM product_contents WHERE parent_id = ?').run(parent.id);
      for (const [i, c] of row.contents.entries()) insertContent.run(newId(), parent.id, children[i], c.quantity);
      // The same numbers can now point at other products (a piece this upload made public):
      // a pack not otherwise changed gets a new revision so installs see it (Codex review of
      // 645bf93), and so do the packs holding it.
      if (links(before) !== links(after) && !changedIds.includes(parent.id) && !madeIds.has(parent.id)) {
        db.prepare(
          "UPDATE products SET revision = revision + 1, updated_at = ? WHERE id = ? AND status <> 'withdrawn'",
        ).run(now, parent.id);
        changedIds.push(parent.id);
        // It was counted as unchanged in the first pass (Codex review of 1a61ce3).
        unchanged--;
        updated++;
      }
    }
    // Packs holding what changed, once each and after every link is in place (Codex review of
    // 1a61ce3): a product revised above isn't bumped again, and one made by this upload stays
    // at revision 1 (Codex review of 014f0eb).
    touchPacksHolding(db, [...changedIds, ...madeIds], now);
    for (const id of nowPublic) {
      retakeApprovalSnapshots(db, id);
      audit(db, {
        actor: options.uploadedBy,
        action: 'publish_waiting',
        targetType: 'products',
        targetId: id,
        detail: {},
      });
    }
    const counts = {
      created,
      updated,
      unchanged,
      problems: plan.problems.filter((p) => p.line > 1).length + withdrawnSince + refusedSince.size,
    };
    db.prepare('UPDATE uploads SET counts = ?, applied_at = ? WHERE id = ?').run(JSON.stringify(counts), now, uploadId);
    audit(db, {
      actor: options.uploadedBy,
      action: 'upload',
      targetType: 'uploads',
      targetId: uploadId,
      detail: { manufacturer: options.manufacturerKey, file: options.fileName, ...counts },
    });
    return { uploadId, created, updated, unchanged, skipped: counts.problems };
  })();
}

/** The upload template as CSV (header row and one example row). */
export function templateCsv(): string {
  const example: Record<string, string> = {
    category: 'rolling_stock',
    // The template's example row: rows whose catalog number starts with EXAMPLE are skipped.
    catalog_number: 'EXAMPLE-50005840',
    name: 'Cylindrical covered hopper',
    scale: 'N',
    road_name: 'CN',
    road_number: '378211',
    car_type: 'Cylindrical covered hopper',
    release_label: 'Release 1',
    release_date: '2024-03',
    msrp: '27.95',
    msrp_currency: 'USD',
    upc: '',
  };
  return `${TEMPLATE_COLUMNS.join(',')}\n${TEMPLATE_COLUMNS.map((c) => example[c] ?? '').join(',')}\n`;
}
