// A product's facts in the community catalog's own shape (docs/community-catalog.md §6.2, data-model
// §13 2026-12-11): list entries by their seed `global_key` (`mfr:atlas`, `road:cn`) instead of this
// collection's ids, so what was sent, what the product holds now and what the catalog published can
// be compared field by field. Pure and browser-safe: no database, no Node.
//
// The same field names are used in `products.local_overrides`, in `catalog_dismissed_corrections`
// and in what is sent, so a field means one thing everywhere.

import type { Category } from '@railtally/shared';
import { normalizeIdentifier } from '../normalize.ts';
import { currentSeedKey } from '../seed/retired.ts';
import type { CatalogProduct } from './community.ts';

export interface CatalogFacts {
  category: Category;
  manufacturerKey: string | null;
  productLineKey: string | null;
  catalogNumber: string | null;
  scaleKey: string | null;
  name: string;
  roadNameKey: string | null;
  roadNumber: string | null;
  reportingMark: string | null;
  /** The catalog keeps paint as text: the entry's name. */
  paintScheme: string | null;
  carTypeKey: string | null;
  prototypeModelKey: string | null;
  trackSystemKey: string | null;
  piecesPerPack: number;
  isKit: boolean;
  /** A set's piece sold only in the set: no number of its own (the maintainer, 2026-12-12). */
  inSetOnly: boolean;
  releaseLabel: string | null;
  release: { on: string; precision: string } | null;
  msrp: { minor: number; currency: string } | null;
  attributes: Record<string, unknown>;
  /** Product identifiers the owner confirmed (never a shop's SKU), normalized, sorted. */
  identifiers: { kind: string; value: string }[];
  /**
   * `*Key` fields whose list entry has no `global_key` (made up by the person): the entry's name,
   * sent as `unlisted` for the maintainer to add to the seed lists first (§4). The key is null.
   */
  unlisted: Partial<Record<KeyField, string>>;
}

/** The fields compared, overridden and dismissed one by one. */
export const FACT_FIELDS = [
  'category',
  'manufacturerKey',
  'productLineKey',
  'catalogNumber',
  'scaleKey',
  'name',
  'roadNameKey',
  'roadNumber',
  'reportingMark',
  'paintScheme',
  'carTypeKey',
  'prototypeModelKey',
  'trackSystemKey',
  'piecesPerPack',
  'isKit',
  'inSetOnly',
  'releaseLabel',
  'release',
  'msrp',
  'attributes',
  'identifiers',
] as const;
export type FactField = (typeof FACT_FIELDS)[number];

export const KEY_FIELDS = [
  'manufacturerKey',
  'productLineKey',
  'scaleKey',
  'roadNameKey',
  'carTypeKey',
  'prototypeModelKey',
  'trackSystemKey',
] as const;
export type KeyField = (typeof KEY_FIELDS)[number];

export function isFactField(field: string): field is FactField {
  return (FACT_FIELDS as readonly string[]).includes(field);
}

/**
 * One field's value, an unlisted entry counting as its text (two made-up names differ). A retired
 * seed key reads as its replacement ("car_type:boxcar-40" is Boxcar since 2026-12-17), so a
 * catalog product still holding the old key doesn't look different from a copy that moved on.
 */
export function factValue(facts: CatalogFacts, field: FactField): unknown {
  const unlisted = (facts.unlisted as Record<string, string | undefined>)[field];
  if (unlisted !== undefined) return { unlisted };
  const value = facts[field];
  return field.endsWith('Key') && typeof value === 'string' ? currentSeedKey(value) : value;
}

/** JSON with object keys sorted, so equal values always compare equal. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

export function sameValue(a: unknown, b: unknown): boolean {
  return canonical(a ?? null) === canonical(b ?? null);
}

export function sameFact(a: CatalogFacts, b: CatalogFacts, field: FactField): boolean {
  return sameValue(factValue(a, field), factValue(b, field));
}

/** A value as stored in `catalog_dismissed_corrections.value`. */
export function encodeFactValue(value: unknown): string {
  return canonical(value ?? null);
}

export function sortIdentifiers(list: { kind: string; value: string }[]): { kind: string; value: string }[] {
  return [...list].sort((a, b) => a.kind.localeCompare(b.kind) || a.value.localeCompare(b.value));
}

/** Kinds the catalog takes; `retailer_sku` is a shop's own number and never leaves the install. */
export const SENT_IDENTIFIER_KINDS = ['upc', 'ean', 'jan', 'mfr_sku'] as const;

/**
 * A catalog product's facts, as RailTally copies them (`useCatalogProduct`): the newest release
 * gives the release and MSRP. Paint and attributes are taken when the answer has them (D4 S4: an
 * approval's snapshot must compare them); a copy doesn't write them, and answers before D4 didn't
 * carry them, so then they count as empty.
 */
export function factsFromCatalogProduct(c: CatalogProduct): CatalogFacts {
  const latest = [...c.releases].sort((a, b) => (a.on ?? '').localeCompare(b.on ?? '')).pop() ?? null;
  const identifiers: { kind: string; value: string }[] = [];
  for (const ident of c.identifiers) {
    if (!(SENT_IDENTIFIER_KINDS as readonly string[]).includes(ident.kind)) continue;
    const value = normalizeIdentifier(ident.kind, ident.value);
    if (value) identifiers.push({ kind: ident.kind, value });
  }
  return {
    category: c.category,
    manufacturerKey: c.manufacturerKey,
    productLineKey: c.productLineKey,
    // A piece sold only in a set has an empty number in the catalog: none here.
    catalogNumber: c.catalogNumber || null,
    scaleKey: c.scaleKey,
    name: c.name,
    roadNameKey: c.roadNameKey,
    roadNumber: c.roadNumber,
    reportingMark: c.reportingMark,
    paintScheme: c.paintScheme ?? null,
    carTypeKey: c.carTypeKey,
    prototypeModelKey: c.prototypeModelKey,
    trackSystemKey: c.category === 'track' ? c.trackSystemKey : null,
    piecesPerPack: c.piecesPerPack,
    isKit: c.isKit,
    inSetOnly: c.inSetOnly ?? false,
    releaseLabel: latest?.label ?? null,
    release: latest?.on && latest.precision ? { on: latest.on, precision: latest.precision } : null,
    msrp:
      latest?.msrpMinor != null && latest.msrpCurrency
        ? { minor: latest.msrpMinor, currency: latest.msrpCurrency }
        : null,
    attributes: c.attributes ?? {},
    identifiers: sortIdentifiers(identifiers),
    unlisted: {},
  };
}

// --- After approval: three versions of each fact ------------------------------------------

/**
 * - `in_step`: the product holds what was published. Nothing to do.
 * - `reviewer_changed`: the reviewer changed it; offer Apply / Keep mine.
 * - `local_changed`: the person changed it after sending; it stays theirs (an override) and is
 *   offered as Suggest this correction.
 * - `both_changed`: both changed it; offer Apply / Keep mine.
 */
export type ApprovalOutcome = 'in_step' | 'reviewer_changed' | 'local_changed' | 'both_changed';

export interface ApprovalField {
  field: FactField;
  outcome: ApprovalOutcome;
  sent: unknown;
  now: unknown;
  published: unknown;
}

/**
 * The facts as the catalog will see them: it takes day, month or year, so a release by quarter
 * goes as its year, dated January 1 (a year date is its first day, and the catalog copies it back
 * into RailTally as it is). Snapshots keep this form, so a retry needs a change that is sent.
 */
export function asSent(facts: CatalogFacts): CatalogFacts {
  if (facts.release?.precision !== 'quarter') return facts;
  return { ...facts, release: { on: `${facts.release.on.slice(0, 4)}-01-01`, precision: 'year' } };
}

/**
 * Compares what was sent, what the product holds now and what the approval published (the
 * catalog's snapshot), field by field (§6.2 "After review"). `corrected` names the fields the
 * reviewer says they changed; a field published differently from what was sent counts as changed
 * by the reviewer too. Only fields that aren't in step are returned.
 */
export function compareAfterApproval(
  sent: CatalogFacts,
  now: CatalogFacts,
  published: CatalogFacts,
  corrected: readonly string[] = [],
): ApprovalField[] {
  const out: ApprovalField[] = [];
  // Compared as it would be sent: an untouched release by quarter went as its year (review C10).
  const nowSent = asSent(now);
  for (const field of FACT_FIELDS) {
    if (sameFact(nowSent, published, field)) continue;
    const reviewer = corrected.includes(field) || !sameFact(sent, published, field);
    const local = !sameFact(nowSent, sent, field);
    const outcome: ApprovalOutcome =
      reviewer && local ? 'both_changed' : reviewer ? 'reviewer_changed' : 'local_changed';
    out.push({
      field,
      outcome,
      sent: factValue(sent, field),
      now: factValue(now, field),
      published: factValue(published, field),
    });
  }
  return out;
}

/**
 * `local_overrides` after a change on a product copied from the catalog: a fact that changed is
 * added, or removed when it went back to the catalog's value (`catalog`, the facts the product
 * was copied with). Without those facts (copied before they were kept) a change can only be
 * added. Fields that didn't change keep whatever they had (a "Keep mine" stays).
 */
export function nextOverrides(
  current: readonly string[],
  before: CatalogFacts,
  after: CatalogFacts,
  catalog: CatalogFacts | null,
): string[] {
  const set = new Set(current);
  for (const field of FACT_FIELDS) {
    if (sameFact(before, after, field)) continue;
    if (catalog && sameFact(after, catalog, field)) set.delete(field);
    else set.add(field);
  }
  return [...set].sort();
}
