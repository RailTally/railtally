// Turns a sheet + mapping into a plan: which products, items, list entries and orders an
// import would create, with warnings, without writing anything (roadmap 1.27 preview).
// applyImport (apply.ts) carries out exactly this plan.

import type { Db } from '@railtally/db';
import { collections, orders, productIdentifiers, products } from '@railtally/db/schema';
import type { CATEGORIES } from '@railtally/shared';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { parseAmountMinor, parseNumberText } from '../amount.ts';
import { EquipmentInput } from '../items/schemas.ts';
import { messageText as T } from '../messages.ts';
import {
  BARCODE_KINDS,
  cleanText,
  isValidGtin,
  normalizeCatalogNumber,
  normalizeCode,
  normalizeIdentifier,
  normalizeName,
} from '../normalize.ts';
import { majorToMinor, minorDigits } from '../orders/cost.ts';
import { findPossibleDuplicates } from '../products/service.ts';
import type { ReferenceKind } from '../reference/registry.ts';
import { guessReference, resolveReference } from '../reference/service.ts';
import { cleanSeriesNumber } from '../series/service.ts';
import { getSettings } from '../settings.ts';
import { GRAMS_PER_OZ, M_PER_FT } from '../units.ts';
import { parseInput } from '../validation.ts';
import {
  type CellValue,
  ENUM_VALUES,
  IMPORT_FIELDS,
  type ImportField,
  ImportMapping,
  type ImportMappingConfig,
  ownValues,
} from './mapping.ts';
import { planSeriesRows, type SeriesImportSummary } from './series.ts';

type Category = (typeof CATEGORIES)[number];

/** A list entry the import refers to: an existing one, or one it will add. */
export type RefPick = { id: string } | { new: string; extra?: Record<string, unknown> } | null;

export interface PlannedRow {
  /** Spreadsheet row number (1-based). */
  row: number;
  /** Why the row isn't imported: nothing identifies it, or it was unticked in the preview. */
  skip: string | null;
  /** Unticked in the preview (mapping.skipRows), so it can be ticked again. */
  skippedByYou: boolean;
  category: Category;
  status: 'owned' | 'preordered' | 'wishlist' | 'draft';
  manufacturer: RefPick;
  productLine: string | null;
  /** The existing product line with that name under this manufacturer, if there is one. */
  productLineId: string | null;
  catalogNumber: string | null;
  scaleId: string | null;
  productName: string;
  /** Key shared by rows that are the same product (same maker + catalog number). */
  productKey: string;
  existingProductId: string | null;
  carType: RefPick;
  roadName: RefPick;
  roadNumber: string | null;
  /**
   * The mark in the cell when the road name it matched has a different one ("Dow Chemical
   * (GATX)" for a leased car): kept on the item as the mark as lettered.
   */
  reportingMark: string | null;
  dccStatus: string | null;
  axleLength: RefPick;
  wheelDiameter: number | null;
  wheelType: RefPick;
  resistorWheels: boolean | null;
  capacity: number | null;
  /** Grams (a Weight (oz) column is converted). */
  weightG: number | null;
  lengthScaleFt: number | null;
  couplerType: RefPick;
  location: RefPick;
  serialNumber: string | null;
  /** The Barcode column's codes (digits only), added to the row's catalog entry. */
  barcodes: string[];
  costMinor: number | null;
  depositMinor: number | null;
  eta: string | null;
  /** Date bought (owned rows), from a "Date bought" column. */
  acquiredOn: string | null;
  vendor: RefPick;
  orderNumber: string | null;
  notes: string | null;
  /** The Tags column's tags (comma or semicolon separated), each an existing or new tag. */
  tags: Exclude<RefPick, null>[];
  /** The Series column: the series this car joins (with seriesNumber, its place). */
  series: RefPick;
  seriesNumber: string | null;
  /** False when the row's car stays out of the series (already elsewhere in it; a warning says). */
  seriesLink: boolean;
  warnings: string[];
}

export type ListField = 'category' | 'status' | 'dccStatus';
export interface ListValue {
  field: ListField;
  raw: string;
  count: number;
  value: string | null;
  how: 'chosen' | 'guessed' | 'unknown';
}

export interface ImportPlan {
  sheet: string;
  currency: string;
  headers: { column: string; header: CellValue }[];
  rows: PlannedRow[];
  /** List entries the import would add. `raw` is the cell text, `field` its column's field. */
  newReferences: { kind: ReferenceKind; name: string; raw: string; field: ImportField }[];
  /**
   * Cell text matched by a best guess rather than by name or alias ("50' Box Car" → Boxcar),
   * for the user to check. Choosing anything for `raw` in the column's values settles it.
   */
  guessedReferences: { kind: ReferenceKind; raw: string; field: ImportField; id: string; name: string }[];
  /**
   * Each different text in the Category, Status and DCC columns, how many rows have it, and
   * what it's read as: chosen in the mapping, guessed, or not understood (value null: the
   * default is used). Choosing a value for `raw` in the column's values settles it.
   */
  listValues: ListValue[];
  /** orders: new ones the import makes; joinedOrders: open orders already there its preorders go on. */
  counts: {
    rows: number;
    skipped: number;
    items: number;
    newProducts: number;
    orders: number;
    joinedOrders: number;
  };
  /** Sum of the cost column over imported rows, for comparing with the sheet's own total. */
  totalCostMinor: number;
  /**
   * The Series columns: places the import adds to series, cars it puts in them, how many of
   * those are catalog entries you already had, and how many owned cars that brings along.
   */
  series: SeriesImportSummary;
}

export const colIndex = (letters: string) => {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};
export const colLetters = (index: number) => {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
};

/** Excel serial date (1900 system) → YYYY-MM-DD. */
/** The largest amount an order accepts (minor units), as in orders/service.ts. */
const MAX_IMPORT_AMOUNT = 1_000_000_000_000;

export function excelDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2_958_465) return null;
  return new Date(Math.round((serial - 25569) * 86_400_000)).toISOString().slice(0, 10);
}

export const asText = (v: CellValue): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};

/** "First Union Rail (FURX)" → name + reporting mark. */
export function splitReportingMark(value: string): { name: string; mark: string | null } {
  const m = /^(.*?)\s*\(([A-Z][A-Z&]{1,5})\)\s*$/.exec(value);
  return m?.[1] ? { name: m[1].trim(), mark: m[2] ?? null } : { name: value, mark: null };
}

/** "Master 40004747" → { line: "Master", number: "40004747" }. */
export function splitProductLine(value: string): { line: string | null; number: string } {
  const m = /^([A-Za-z][A-Za-z.&'-]*(?:\s+[A-Za-z][A-Za-z.&'-]*)?)\s+([A-Za-z]?\d[\w\-./ ]*)$/.exec(value.trim());
  return m?.[1] && m[2] ? { line: m[1], number: m[2].trim() } : { line: null, number: value.trim() };
}

/** A list entry's name is at most this long (reference/service.ts). */
const NAME_MAX = 120;

/** An item holds at most this many tags (items/schemas.ts). */
const MAX_TAGS = 50;

/** "State cars; Display, N scale" → each tag once, trimmed. Commas, semicolons and line breaks separate. */
export function splitTags(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(/[,;\n]/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

/**
 * Reads a Barcode cell (2026-12-17): one or more codes separated by commas, semicolons or line
 * breaks, spaces and dashes inside a code ignored. Text with no digits ("n/a", "none") is a blank. A UPC kept as a number in Excel loses
 * its leading zero ("22899123456"), so an 11-digit code that is a valid UPC with the zero back
 * gets it back. Letters (a maker's own code, or Excel's "2.28991E+11") or fewer than 8 digits
 * aren't a barcode: those go in `bad`.
 */
export function readBarcodes(value: CellValue): { codes: string[]; bad: string[] } {
  const codes: string[] = [];
  const bad: string[] = [];
  for (const part of String(value ?? '').split(/[,;\n]/)) {
    const text = part.trim();
    if (!/\d/.test(text)) continue;
    let digits = text.replace(/[\s-]+/g, '');
    if (!/^\d{8,14}$/.test(digits)) {
      bad.push(text);
      continue;
    }
    if (digits.length === 11 && isValidGtin(`0${digits}`)) digits = `0${digits}`;
    if (!codes.includes(digits)) codes.push(digits);
  }
  return { codes, bad };
}

/** Reads typical DCC wording ("Built-in w/sound", "DCC ready", "DC") into a DCC status. */
export function guessDcc(value: string): string | null {
  const v = value.toLowerCase();
  if (/sound/.test(v)) return 'dcc_sound';
  if (/ready|plug/.test(v)) return 'dcc_ready';
  if (/dcc|decoder|built.?in|installed/.test(v)) return 'dcc_installed';
  if (/\bdc\b|analog/.test(v)) return 'dc_only';
  return null;
}

function guessEnum(field: 'category' | 'status' | 'dccStatus', raw: string): string | null {
  if (field === 'dccStatus') return guessDcc(raw);
  const v = normalizeName(raw) ?? '';
  const options = ENUM_VALUES[field] as readonly string[];
  const direct = options.find((o) => normalizeName(o) === v);
  if (direct) return direct;
  if (field === 'category') {
    if (/loco|engine/.test(v)) return 'locomotive';
    // Before "car": "Road vehicles", "Automobiles". Containers and highway trailers carry
    // reporting marks, so they're rolling stock (data-model §4).
    if (/vehicle|automobile|^trucks?\b|^bus(s?es)?\b/.test(v)) return 'vehicle';
    if (/car|rolling|freight|passenger|container|trailer|intermodal/.test(v)) return 'rolling_stock';
    if (/build|structure/.test(v)) return 'structure';
    if (/scener|^tree|landscap|groundcover|grass|^rock|terrain/.test(v)) return 'scenery';
    if (/figure|^people|^animal/.test(v)) return 'figure';
    if (/accessor|detail/.test(v)) return 'accessory';
  }
  if (field === 'status') {
    if (/pre.?order|ordered/.test(v)) return 'preordered';
    if (/wish|want/.test(v)) return 'wishlist';
    if (/have|own|received|yes/.test(v)) return 'owned';
  }
  return null;
}

export type DateOrder = 'mdy' | 'dmy';

/**
 * A date typed as text → YYYY-MM-DD, or null. "3/14/2024" or "3/14/24" with month/day/year
 * (US, as Excel shows dates there); "14/03/2024", "14.03.2024" or "14-03-24" with
 * day/month/year (L2 review C3). Year-first "2024/03/14" works either way. A two-digit year
 * after this year's is last century ("6/1/97" → 1997), like Excel's own rule of thumb.
 */
export function textDate(value: string, order: DateOrder = 'mdy', now = new Date()): string | null {
  const v = value.trim();
  const ymd = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(v);
  let year: number;
  let month: number;
  let day: number;
  if (ymd) {
    [year, month, day] = [Number(ymd[1]), Number(ymd[2]), Number(ymd[3])];
  } else {
    const m = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{2}|\d{4})$/.exec(v);
    if (!m) return null;
    const [, a = '', , b = '', yy = ''] = m;
    const thisYear = now.getFullYear() % 100;
    year = yy.length === 2 ? (Number(yy) > thisYear ? 1900 : 2000) + Number(yy) : Number(yy);
    [month, day] = order === 'dmy' ? [Number(b), Number(a)] : [Number(a), Number(b)];
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d.toISOString().slice(0, 10);
}

/** Month/day/year only (kept for callers that mean the US way). */
export function usDate(value: string, now = new Date()): string | null {
  return textDate(value, 'mdy', now);
}

/** The date order an import uses: the mapping's, else the collection setting's, else month/day/year. */
export function importDateOrder(db: Db, collectionId: string, mapping: { dateOrder?: DateOrder }): DateOrder {
  if (mapping.dateOrder) return mapping.dateOrder;
  const setting = getSettings(db, collectionId)['import.date_order'];
  return setting === 'auto' ? 'mdy' : setting;
}

/** Name candidates for an axle length cell like 0.553 (seed names look like "0.553 in"). */
export function axleNames(raw: CellValue): string[] {
  // "0.553 in", "0,553": the unit dropped, then the shared reader (decimal comma too).
  const n = typeof raw === 'number' ? raw : (parseNumberText(String(raw).replace(/[^\d.,]/g, '')) ?? Number.NaN);
  if (!Number.isFinite(n) || n <= 0) return [String(raw)];
  const fixed = n.toFixed(Math.max(3, (String(n).split('.')[1] ?? '').length));
  return [`${fixed} in`, fixed, `.${fixed.split('.')[1]}`];
}

/** Ounces → grams, to a tenth of a gram (RP-20.1 is in ounces; items store grams). */
export function ouncesToGrams(oz: number): number {
  return Math.round(oz * GRAMS_PER_OZ * 10) / 10;
}

/** Scale metres → scale feet (stored in feet, which JMRI needs). */
export function metresToFeet(m: number): number {
  return Math.round((m / M_PER_FT) * 1000) / 1000;
}

export function planImport(
  db: Db,
  collectionId: string,
  sheet: { name: string; rows: CellValue[][] },
  mappingInput: unknown,
): ImportPlan {
  const mapping: ImportMappingConfig = parseInput(ImportMapping, mappingInput);
  const currency =
    db.select({ c: collections.baseCurrency }).from(collections).where(eq(collections.id, collectionId)).get()?.c ??
    'USD';
  const digits = minorDigits(currency);
  const dateOrder = importDateOrder(db, collectionId, mapping);
  const first = colIndex(mapping.firstColumn);
  const last = Math.max(first, colIndex(mapping.lastColumn));
  const headerCells = sheet.rows[mapping.headerRow - 1] ?? [];
  const headers = Array.from({ length: last - first + 1 }, (_, i) => ({
    column: colLetters(first + i),
    header: headerCells[first + i] ?? null,
  }));
  const fieldColumn = new Map<ImportField, string>();
  for (const [col, spec] of Object.entries(mapping.columns)) {
    const idx = colIndex(col);
    if (spec.field !== 'ignore' && idx >= first && idx <= last && !fieldColumn.has(spec.field)) {
      fieldColumn.set(spec.field, col);
    }
  }
  // Each column's value map once, with only its own keys (not copied for every row).
  const ownedValues = new Map<ImportField, Record<string, string | null> | undefined>(
    [...fieldColumn].map(([f, col]) => [f, ownValues(mapping.columns[col]?.values)]),
  );

  const newRefs = new Map<string, { kind: ReferenceKind; name: string; raw: string; field: ImportField }>();
  const listValues = new Map<string, ListValue>();
  // Off while planning a row unticked in the preview: its texts add no list entries, guesses or
  // value choices to the preview, since nothing of it is imported.
  let collecting = true;
  const seenValue = (field: ListField, raw: string, value: string | null, how: ListValue['how']) => {
    if (!collecting) return;
    // A value map's keys are at most 200 characters, so a longer text can't be given a meaning.
    if (raw.length > 200) return;
    const key = JSON.stringify([field, raw]);
    const known = listValues.get(key);
    if (known) known.count++;
    else listValues.set(key, { field, raw, count: 1, value, how });
  };
  // Each column's value-map keys by normalised text, for sameSpelling().
  const spellings = new Map<ImportField, Map<string, string>>();
  const sameSpelling = (field: ImportField, raw: string): string => {
    let byNorm = spellings.get(field);
    if (!byNorm) {
      byNorm = new Map();
      for (const k of Object.keys(ownedValues.get(field) ?? {})) {
        const n = normalizeName(k);
        if (n && !byNorm.has(n)) byNorm.set(n, k);
      }
      spellings.set(field, byNorm);
    }
    return byNorm.get(normalizeName(raw) ?? '') ?? raw;
  };
  /**
   * The value-map key a choice in the preview was made under for this cell: the same text, the
   * same spelling, or a key standing for the same new entry once its name is worked out
   * ("0.544" and "0.544 in", "First Union Rail (FURX)" and "First Union Rail"): the preview lists
   * such cells as one entry (Antigravity review U2).
   */
  const chosenKey = (field: ImportField, raw: string, derive: (text: string) => string): string | undefined => {
    const values = ownedValues.get(field);
    if (!values) return undefined;
    if (raw in values) return raw;
    const spelled = sameSpelling(field, raw);
    if (spelled in values) return spelled;
    const wanted = normalizeName(derive(raw));
    if (!wanted) return undefined;
    return Object.keys(values).find((k) => normalizeName(derive(k)) === wanted);
  };
  // The row being planned's warnings, for resolveRef (set at the start of each row).
  let rowWarnings: string[] = [];
  // Set when nameFits() refuses a name, so the caller can tell "too long" from "left empty on purpose".
  let nameRefused = false;
  /**
   * A new list entry's name the list would refuse (longer than NAME_MAX once tidied) is left
   * empty with a warning, instead of failing the whole import at apply (Codex review 2026-12-14).
   */
  const nameFits = (field: ImportField, raw: string): boolean => {
    // Nothing a list can file it under ("-"): left empty, not a crash at apply (Antigravity U3).
    if (!normalizeName(raw)) {
      rowWarnings.push(T('import.nameNoLetters', { field: IMPORT_FIELDS[field].label, text: raw }));
      nameRefused = true;
      return false;
    }
    if ((cleanText(raw)?.length ?? 0) <= NAME_MAX) return true;
    rowWarnings.push(T('import.nameTooLong', { field: IMPORT_FIELDS[field].label, max: NAME_MAX }));
    nameRefused = true;
    return false;
  };
  const guessed = new Map<string, ImportPlan['guessedReferences'][number]>();
  // Kinds whose cells are often descriptions with the type inside ("Kaolin Tank Car").
  const GUESSABLE: ReferenceKind[] = ['car_type'];
  const resolveRef = (
    field: ImportField,
    kind: ReferenceKind,
    raw: string,
    values: Record<string, string | null> | undefined,
    scope?: string | null,
  ): RefPick => {
    // The preview offers one spelling of a new entry ("State cars"); what's chosen for it also
    // covers the other spellings it stands for ("state cars", "State Cars": 2026-12-14).
    const key = values && !(raw in values) ? sameSpelling(field, raw) : raw;
    if (values && key in values) {
      const v = values[key];
      if (v === null || v === undefined) return null;
      if (v !== 'new') return { id: v };
    } else {
      const found = resolveReference(db, collectionId, kind, raw, scope);
      if (found) return { id: found.id };
      const guess = GUESSABLE.includes(kind) ? guessReference(db, collectionId, kind, raw, scope) : null;
      if (guess) {
        if (collecting) guessed.set(`${kind}:${raw}`, { kind, raw, field, id: guess.id, name: guess.name });
        return { id: guess.id };
      }
    }
    if (!nameFits(field, raw)) return null;
    const refKey = `${kind}:${normalizeName(raw)}`;
    if (collecting && !newRefs.has(refKey)) newRefs.set(refKey, { kind, name: raw, raw, field });
    return { new: raw };
  };

  const toMinor = (v: CellValue): number | null | undefined => {
    if (v === null) return null;
    // Text goes through the shared reader: "24,99", "€49.95", "12.50 USD" (L2 review C2).
    if (typeof v !== 'number') return parseAmountMinor(String(v), digits, { round: true }) ?? undefined;
    return Number.isFinite(v) ? majorToMinor(v, digits) : undefined;
  };

  const productKeys = new Set<string>();
  /** Rows with no maker, by number/scale/category: the first row's name, to flag a different product. */
  const noMakerNames = new Map<string, { row: number; name: string }>();
  /**
   * The catalog entry a row is, by maker and catalog number, only when exactly one fits its
   * category and scale (one without a scale fits any; a row without one takes the only entry).
   * Several that fit: none is guessed, a new entry is made and the row says why, so setting the
   * Scale column settles it (Codex adversarial review 2026-12-09, batch 4).
   */
  const matchProduct = (
    manufacturerId: string,
    catalogNorm: string,
    category: string,
    scaleId: string | null,
  ): string | null => {
    const ids = findPossibleDuplicates(db, collectionId, manufacturerId, catalogNorm);
    if (ids.length === 0) return null;
    const found = db
      .select({ id: products.id, category: products.category, scaleId: products.scaleId })
      .from(products)
      .where(inArray(products.id, ids))
      .all()
      .filter((p) => p.category === category && (!scaleId || !p.scaleId || p.scaleId === scaleId));
    if (found.length === 1) return found[0]?.id ?? null;
    const exact = found.filter((p) => scaleId && p.scaleId === scaleId);
    if (exact.length === 1) return exact[0]?.id ?? null;
    if (found.length > 1) ambiguous = found.length;
    return null;
  };
  let ambiguous = 0;
  // Who already has each barcode: live catalog entries (by product id) and, as rows are planned,
  // the sheet's own rows (by existing product id, else new-entry key), to warn when a code is on a
  // different entry. Makers do reuse codes, so it's a warning, not a refusal. Matched the way a
  // scan is (findProductsByBarcode): any UPC/EAN/JAN or maker's code with that value, so a
  // 10-digit Micro-Trains code saved as a maker's code counts too (Codex and Antigravity reviews
  // of d7d7335).
  const barcodeOwners = new Map<string, Set<string>>();
  const ownBarcode = (norm: string, owner: string) =>
    barcodeOwners.set(norm, (barcodeOwners.get(norm) ?? new Set()).add(owner));
  const barcodeKeys = (code: string) =>
    [...new Set([normalizeIdentifier('upc', code), normalizeIdentifier('mfr_sku', code)])].filter(
      (n): n is string => n !== null,
    );
  if (fieldColumn.has('barcode')) {
    for (const b of db
      .select({ productId: productIdentifiers.productId, valueNorm: productIdentifiers.valueNorm })
      .from(productIdentifiers)
      .innerJoin(products, eq(products.id, productIdentifiers.productId))
      .where(
        and(
          eq(productIdentifiers.collectionId, collectionId),
          inArray(productIdentifiers.kind, [...BARCODE_KINDS, 'mfr_sku']),
          isNull(products.deletedAt),
        ),
      )
      .all()) {
      ownBarcode(b.valueNorm, b.productId);
    }
  }
  const rows: PlannedRow[] = [];
  const lastRow = Math.min(mapping.lastRow ?? sheet.rows.length, sheet.rows.length);
  const skipRows = new Set(mapping.skipRows ?? []);
  for (let r = mapping.headerRow; r < lastRow; r++) {
    const cells = sheet.rows[r] ?? [];
    const slice = cells.slice(first, last + 1);
    if (slice.every((c) => c === null || c === undefined || String(c).trim() === '')) continue;
    const skippedByYou = skipRows.has(r + 1);
    collecting = !skippedByYou;
    const cell = (f: ImportField): CellValue => {
      const col = fieldColumn.get(f);
      return col ? (cells[colIndex(col)] ?? null) : null;
    };
    const valuesOf = (f: ImportField) => ownedValues.get(f);
    const warnings: string[] = [];
    rowWarnings = warnings;
    const enumOf = (f: ListField): string | null => {
      const raw = asText(cell(f));
      if (!raw) return null;
      const mapped = valuesOf(f)?.[raw];
      if (mapped !== undefined) {
        seenValue(f, raw, mapped, 'chosen');
        return mapped;
      }
      const guess = guessEnum(f, raw);
      seenValue(f, raw, guess, guess ? 'guessed' : 'unknown');
      if (!guess) {
        const key = f === 'dccStatus' ? 'import.notUnderstood' : 'import.notUnderstoodDefault';
        warnings.push(T(key, { field: IMPORT_FIELDS[f].label, text: raw }));
      }
      return guess;
    };

    const category = (enumOf('category') as Category | null) ?? mapping.defaults.category;
    const status = (enumOf('status') as PlannedRow['status'] | null) ?? mapping.defaults.status;
    const makerText = asText(cell('manufacturer'));
    nameRefused = false;
    const manufacturer = makerText
      ? resolveRef('manufacturer', 'manufacturer', makerText, valuesOf('manufacturer'))
      : null;
    const makerRefused = nameRefused;

    let catalog = asText(cell('catalogNumber'));
    let productLine: string | null = null;
    if (catalog && mapping.splitProductLine) {
      const split = splitProductLine(catalog);
      productLine = split.line;
      catalog = split.number;
    }
    // A Product line column wins over a line split off the product number (2026-12-14).
    const lineText = asText(cell('productLine'));
    if (lineText) productLine = lineText;
    // A line belongs to a maker: with none (left empty, refused, or none given) it can't be kept,
    // whether from its column or split off the number (Antigravity review U1).
    if (productLine && !manufacturer) {
      warnings.push(T('import.productLineNoMaker', { line: productLine }));
      productLine = null;
    }
    // Scale: the row's Scale column, else the import's default. New scales need a ratio and
    // gauge, so an unknown scale name is left empty with a warning instead of being added.
    let scaleId = mapping.defaults.scaleId ?? null;
    const scaleText = asText(cell('scale'));
    if (scaleText) {
      const mapped = valuesOf('scale')?.[scaleText];
      const found =
        mapped && mapped !== 'new' ? { id: mapped } : resolveReference(db, collectionId, 'scale', scaleText);
      if (found) scaleId = found.id;
      else warnings.push(T('import.scaleMissing', { scale: scaleText }));
    }
    const carTypeText = asText(cell('carType'));
    const carType =
      carTypeText && category === 'rolling_stock'
        ? resolveRef('carType', 'car_type', carTypeText, valuesOf('carType'))
        : null;
    const productName = asText(cell('productName')) ?? carTypeText ?? catalog ?? '';

    const roadText = asText(cell('roadName'));
    let roadName: RefPick = null;
    let letteredMark: string | null = null;
    if (roadText) {
      const chosen = valuesOf('roadName');
      // A choice made for this text (or another spelling of it) comes first. One made for the
      // same name with another mark counts only once this text matches nothing in the lists, so
      // it can't override a road found by its own mark (Codex review of U2, H2).
      const spelled = chosen ? (roadText in chosen ? roadText : sameSpelling('roadName', roadText)) : undefined;
      const sameName = () => chosenKey('roadName', roadText, (t) => splitReportingMark(t).name);
      if (chosen && spelled !== undefined && spelled in chosen) {
        roadName = resolveRef('roadName', 'road_name', spelled, chosen);
      } else {
        // "First Union Rail (FURX)": try the whole text, the bare name, then the mark.
        const { name, mark } = splitReportingMark(roadText);
        const byName =
          resolveReference(db, collectionId, 'road_name', roadText) ??
          resolveReference(db, collectionId, 'road_name', name);
        const found = byName ?? (mark ? resolveReference(db, collectionId, 'road_name', mark) : null);
        if (found) {
          roadName = { id: found.id };
          // Matched by name but lettered with another mark: keep that mark on the item.
          if (byName && mark && mark.toUpperCase() !== String(found.reportingMark ?? '').toUpperCase()) {
            letteredMark = mark.toUpperCase();
          }
        } else if (chosen && sameName() !== undefined) {
          roadName = resolveRef('roadName', 'road_name', sameName() as string, chosen);
        } else if (!nameFits('roadName', name)) {
          roadName = null;
        } else {
          if (collecting)
            newRefs.set(`road_name:${normalizeName(name)}`, {
              kind: 'road_name',
              name,
              raw: roadText,
              field: 'roadName',
            });
          roadName = { new: name, extra: mark ? { reportingMark: mark } : {} };
        }
      }
    }

    const axleRaw = cell('axleLength');
    let axleLength: RefPick = null;
    if (axleRaw !== null && category === 'rolling_stock') {
      const names = axleNames(axleRaw);
      const axleKey = chosenKey('axleLength', String(axleRaw), (t) => axleNames(t)[0] ?? t);
      const mapped = axleKey === undefined ? undefined : valuesOf('axleLength')?.[axleKey];
      const name = names[0] ?? String(axleRaw);
      if (mapped === null) axleLength = null;
      else if (mapped !== undefined && mapped !== 'new') axleLength = { id: mapped };
      else {
        // Choices are keyed by the cell text ("0.544"); new entries get a seed-style name ("0.544 in").
        const found =
          mapped === 'new'
            ? null
            : names.map((n) => resolveReference(db, collectionId, 'axle_length', n)).find(Boolean);
        if (found) axleLength = { id: found.id };
        else if (!nameFits('axleLength', name)) axleLength = null;
        else {
          if (collecting)
            newRefs.set(`axle_length:${normalizeName(name)}`, {
              kind: 'axle_length',
              name,
              raw: String(axleRaw),
              field: 'axleLength',
            });
          axleLength = { new: name };
        }
      }
    }

    const wheelText = asText(cell('wheelType'));
    const wheelType =
      wheelText && category !== 'locomotive'
        ? resolveRef('wheelType', 'wheel_type', wheelText, valuesOf('wheelType'))
        : null;
    const vendorText = asText(cell('vendor'));
    const vendor = vendorText ? resolveRef('vendor', 'retailer', vendorText, valuesOf('vendor')) : null;

    const numberOf = (f: ImportField): number | null => {
      const v = cell(f);
      if (v === null) return null;
      // "12,5" is twelve and a half, not 125 (L2 review C2).
      const n = typeof v === 'number' ? v : (parseNumberText(String(v)) ?? Number.NaN);
      if (!Number.isFinite(n)) {
        warnings.push(T('import.notNumber', { field: IMPORT_FIELDS[f].label, text: String(v) }));
        return null;
      }
      return n;
    };
    // A negative or huge amount would pass here and fail at Import (pre-beta review 2026-12-10).
    const amountOf = (f: 'cost' | 'deposit'): number | null | undefined => {
      const minor = toMinor(cell(f));
      if (minor === null || minor === undefined) return minor;
      if (minor >= 0 && minor <= MAX_IMPORT_AMOUNT) return minor;
      warnings.push(T('import.outOfRange', { field: IMPORT_FIELDS[f].label, text: String(cell(f)) }));
      return null;
    };
    const costMinor = amountOf('cost');
    if (costMinor === undefined) warnings.push(T('import.costNotAmount', { text: String(cell('cost')) }));
    const depositMinor = amountOf('deposit');
    const dateOf = (f: 'eta' | 'acquiredOn'): string | null => {
      const raw = cell(f);
      if (raw === null) return null;
      const iso =
        typeof raw === 'number'
          ? excelDate(raw)
          : /^\d{4}-\d{2}-\d{2}/.test(String(raw))
            ? String(raw).slice(0, 10)
            : textDate(String(raw), dateOrder);
      if (!iso) warnings.push(T('import.dateNotUnderstood', { field: IMPORT_FIELDS[f].label, text: String(raw) }));
      return iso;
    };
    const eta = dateOf('eta');
    const acquiredOn = dateOf('acquiredOn');
    const resistorText = asText(cell('resistorWheels'));
    const wheelDiameter = numberOf('wheelDiameter');
    const axleMeasuredValue = numberOf('axleMeasured');
    const measuredAxle = axleMeasuredValue === null ? null : T('import.measuredAxle', { value: axleMeasuredValue });
    const capacity = numberOf('capacity');
    const grams = numberOf('weightG');
    const ounces = numberOf('weightOz');
    const weightG = grams ?? (ounces === null ? null : ouncesToGrams(ounces));
    const metres = numberOf('lengthScaleM');
    const feet = numberOf('lengthScaleFt');
    const lengthScaleFt = feet ?? (metres === null ? null : metresToFeet(metres));
    /** A number the item itself would refuse is left empty with a warning, not failed at Import. */
    const allowed = (
      f: keyof typeof IMPORT_FIELDS,
      key: 'wheelDiameterIn' | 'capacity' | 'weightG' | 'lengthScaleFt',
      v: number | null,
    ): number | null => {
      if (v === null || EquipmentInput.shape[key].safeParse(v).success) return v;
      warnings.push(T('import.outOfRange', { field: IMPORT_FIELDS[f].label, text: String(cell(f) ?? v) }));
      return null;
    };
    const couplerText = asText(cell('couplerType'));
    const couplerType =
      couplerText && category !== 'track'
        ? resolveRef('couplerType', 'coupler_type', couplerText, valuesOf('couplerType'))
        : null;
    const locationText = asText(cell('location'));
    const location = locationText ? resolveRef('location', 'location', locationText, valuesOf('location')) : null;
    const seriesText = asText(cell('series'));
    const seriesPick = seriesText ? resolveRef('series', 'series', seriesText, valuesOf('series')) : null;
    // Cleaned as the entry will store it, so preview and apply agree (a bare "#" is no number).
    const seriesNumber = cleanSeriesNumber(asText(cell('seriesNumber')));
    if (seriesNumber && !seriesText) warnings.push(T('import.seriesNumberNoSeries', { number: seriesNumber }));
    const tags: Exclude<RefPick, null>[] = [];
    const tagIds = new Set<string>();
    const tagTexts = new Set<string>();
    for (const raw of splitTags(asText(cell('tags')))) {
      // The same tag twice ("Display, display") goes on once.
      const text = normalizeName(raw) ?? raw;
      if (tagTexts.has(text)) continue;
      // Checked before resolving, so a tag left off isn't listed as a new entry (Antigravity U4).
      if (tags.length === MAX_TAGS) {
        warnings.push(T('import.tooManyTags', { count: MAX_TAGS }));
        break;
      }
      tagTexts.add(text);
      const tag = resolveRef('tags', 'tag', raw, valuesOf('tags'));
      if (!tag) continue;
      // Two spellings of one existing tag (a name and its alias) go on once too.
      const key = 'id' in tag ? tag.id : `new:${normalizeName(tag.new)}`;
      if (tagIds.has(key)) continue;
      tagIds.add(key);
      tags.push(tag);
    }

    const productLineId =
      productLine && manufacturer && 'id' in manufacturer
        ? (resolveReference(db, collectionId, 'product_line', productLine, manufacturer.id)?.id ?? null)
        : null;
    if (productLine && !productLineId && !nameFits('productLine', productLine)) productLine = null;

    const makerKey = manufacturer
      ? 'id' in manufacturer
        ? manufacturer.id
        : `new:${normalizeName(manufacturer.new)}`
      : // A maker name too long for the lists is left empty, but still keeps its rows apart from
        // another maker's with the same number (Codex review 2026-12-14).
        // A maker left empty on purpose (Leave empty) groups like a blank one.
        makerRefused && makerText
        ? `text:${normalizeName(makerText)}`
        : '-';
    const catalogNorm = normalizeCatalogNumber(catalog);
    // One catalog entry per maker, catalog number, scale and category: the same number in two
    // scales, or for a loco and a car, is two products (Codex adversarial reviews 2026-12-09).
    // With no maker at all (blank or Leave empty) the number alone doesn't say which product it
    // is, so the product name joins the key: two different products stay two entries (W22).
    const baseKey = `${makerKey}|${catalogNorm}|${scaleId ?? '-'}|${category}`;
    const nameKey = makerKey === '-' ? productNameKey(productName) : '';
    const productKey = catalogNorm ? (nameKey ? `${baseKey}|${nameKey}` : baseKey) : `row:${r + 1}`;
    if (catalogNorm && makerKey === '-') {
      const firstName = noMakerNames.get(baseKey);
      if (!firstName) noMakerNames.set(baseKey, { row: r + 1, name: nameKey });
      else if (firstName.name !== nameKey) {
        warnings.push(T('import.noMakerDifferentNames', { row: firstName.row, catalog: catalog ?? '' }));
      }
    }
    ambiguous = 0;
    const existingProductId =
      manufacturer && 'id' in manufacturer && catalogNorm
        ? matchProduct(manufacturer.id, catalogNorm, category, scaleId)
        : null;
    if (ambiguous) warnings.push(T('import.catalogAmbiguous', { count: ambiguous, catalog: catalog ?? '' }));

    // Nothing to identify it wins: such a row can't be imported, ticked or not.
    const unidentifiable = !makerText && !catalog && !productName;
    const skip = unidentifiable ? T('import.nothingToIdentify') : skippedByYou ? T('import.skippedByYou') : null;
    const barcodeCell = readBarcodes(cell('barcode'));
    for (const text of barcodeCell.bad) warnings.push(T('import.barcodeNotUnderstood', { text }));
    const barcodeOwner = existingProductId ?? productKey;
    for (const code of barcodeCell.codes) {
      if ((code.length === 12 || code.length === 13) && !isValidGtin(code)) {
        warnings.push(T('import.barcodeCheckDigit', { code }));
      }
      const keys = barcodeKeys(code);
      if (keys.some((k) => [...(barcodeOwners.get(k) ?? [])].some((o) => o !== barcodeOwner))) {
        warnings.push(T('import.barcodeShared', { code }));
      }
      // An earlier row of this sheet counts for later ones (Codex review of d7d7335).
      if (!skip) for (const k of keys) ownBarcode(k, barcodeOwner);
    }
    if (!skip && costMinor === null && status === 'owned') warnings.push(T('import.noCost'));
    if (!skip && costMinor === 0) warnings.push(T('import.costZero'));
    if (!skip && !existingProductId) productKeys.add(productKey);

    rows.push({
      row: r + 1,
      skip,
      skippedByYou: skippedByYou && !unidentifiable,
      category,
      status,
      manufacturer,
      productLine,
      productLineId,
      catalogNumber: catalog,
      scaleId,
      productName: productName || 'Unnamed',
      productKey,
      existingProductId,
      carType,
      roadName,
      roadNumber: asText(cell('roadNumber')),
      reportingMark: letteredMark,
      dccStatus: category === 'locomotive' ? enumOf('dccStatus') : null,
      axleLength,
      wheelDiameter: allowed(
        'wheelDiameter',
        'wheelDiameterIn',
        wheelDiameter === null ? null : Math.round(wheelDiameter),
      ),
      wheelType,
      resistorWheels: resistorText ? /^(y|yes|true|1|x)$/i.test(resistorText) : null,
      capacity: allowed('capacity', 'capacity', capacity === null ? null : Math.round(capacity)),
      weightG: allowed(grams === null ? 'weightOz' : 'weightG', 'weightG', weightG),
      lengthScaleFt: allowed(
        feet === null && metres !== null ? 'lengthScaleM' : 'lengthScaleFt',
        'lengthScaleFt',
        lengthScaleFt,
      ),
      couplerType,
      location,
      serialNumber: asText(cell('serialNumber')),
      barcodes: barcodeCell.codes,
      costMinor: costMinor ?? null,
      depositMinor: depositMinor ?? null,
      eta,
      acquiredOn,
      vendor,
      orderNumber: asText(cell('orderNumber')),
      notes: [asText(cell('notes')), measuredAxle].filter(Boolean).join('\n') || null,
      tags,
      series: seriesPick,
      seriesNumber: seriesPick ? seriesNumber : null,
      seriesLink: seriesPick !== null,
      warnings,
    });
  }

  collecting = true;
  const live = rows.filter((r) => !r.skip);
  const seriesSummary = planSeriesRows(db, collectionId, live);
  // Rows that are one new catalog entry share its product line: the first row that names one
  // decides, wherever it is in the sheet; a different line later on is reported (Codex review
  // 2026-12-14: a blank first row used to drop the line).
  const lineFrom = new Map<string, PlannedRow>();
  for (const r of live) {
    if (r.existingProductId || !r.productLine) continue;
    const first = lineFrom.get(r.productKey);
    if (!first) lineFrom.set(r.productKey, r);
    else if (normalizeName(first.productLine) !== normalizeName(r.productLine)) {
      r.warnings.push(
        T('import.productLineConflict', { line: r.productLine, kept: first.productLine ?? '', row: first.row }),
      );
    }
  }
  for (const r of live) {
    const first = r.existingProductId ? undefined : lineFrom.get(r.productKey);
    if (first) {
      r.productLine = first.productLine;
      r.productLineId = first.productLineId;
    }
  }
  // Only preorders become orders; other rows keep their cost on the item (decided 2026-11-26).
  const groups = new Map<string, PlannedRow>();
  for (const r of live) {
    if (r.costMinor === null || r.costMinor === 0 || r.status !== 'preordered') continue;
    const key = orderGroupKey(r);
    if (!groups.has(key)) groups.set(key, r);
  }
  const joining = [...groups.values()].filter(
    (r) => r.vendor && 'id' in r.vendor && openOrderFor(db, collectionId, r.vendor.id, r.orderNumber, currency),
  ).length;
  return {
    sheet: sheet.name,
    currency,
    headers,
    rows,
    newReferences: [...newRefs.values()],
    guessedReferences: [...guessed.values()],
    listValues: [...listValues.values()],
    counts: {
      rows: rows.length,
      skipped: rows.length - live.length,
      items: live.length,
      newProducts: productKeys.size,
      orders: groups.size - joining,
      joinedOrders: joining,
    },
    totalCostMinor: live.reduce((a, r) => a + (r.costMinor ?? 0), 0),
    series: seriesSummary,
  };
}

/** Preorder rows with the same seller and order number (punctuation, spaces and capitals aside) share an order. */
export function orderGroupKey(r: Pick<PlannedRow, 'vendor' | 'orderNumber'>): string {
  // A new seller is one entry however it's spelled, as apply's pick() makes it (Codex review).
  const v = r.vendor;
  const seller = !v ? '' : 'id' in v ? `id:${v.id}` : `new:${normalizeName(v.new) ?? ''}`;
  return `${seller}|${normalizeCode(r.orderNumber) ?? ''}`;
}

/**
 * The open order a preorder row joins (2026-12-08): same seller and order number (normalizeCode:
 * punctuation, spaces and capitals aside), same currency, a purchase still open or partly
 * received. The oldest if several. Rows without an order number never join one: nothing says
 * they belong together.
 */
export function openOrderFor(
  db: Db,
  collectionId: string,
  retailerId: string,
  orderNumber: string | null | undefined,
  currency: string,
): string | null {
  const number = normalizeCode(orderNumber);
  if (!number) return null;
  return (
    db
      .select({ id: orders.id, n: orders.orderNumber })
      .from(orders)
      .where(
        and(
          eq(orders.collectionId, collectionId),
          eq(orders.direction, 'purchase'),
          eq(orders.retailerId, retailerId),
          eq(orders.currency, currency),
          isNull(orders.deletedAt),
          inArray(orders.status, ['open', 'partially_received']),
        ),
      )
      .orderBy(asc(orders.createdAt), asc(orders.id))
      .all()
      .find((o) => normalizeCode(o.n) === number)?.id ?? null
  );
}

/**
 * Product-name key for rows with no maker. normalizeName keeps only a-z and 0-9, so names in
 * other scripts would all collapse to an empty key; this one keeps every letter and digit
 * (accents and case still don't matter).
 */
function productNameKey(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}
