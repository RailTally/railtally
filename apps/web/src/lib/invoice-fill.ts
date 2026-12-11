// Matching what an invoice says against the collection (invoice autofill, 2026-12-05): the
// shop against the sellers list, makers/scales/road names against their lists, and each line
// against items already entered (a preorder being billed, an item typed in earlier).
// Suggestions only: the order form shows the result for checking.

import type { InvoiceLine } from '@railtally/core/invoice';
import { normalizeCode, normalizeName } from '@railtally/core/normalize';
import type { ItemSummary, RefRow } from './queries.ts';

const names = (r: RefRow) => [r.name, ...r.aliases].map((n) => normalizeName(n)).filter((n): n is string => !!n);

/** The seller whose name (or other name) appears in the invoice text; the longest wins. */
export function matchRetailer(rows: RefRow[] | undefined, text: string): string | null {
  const hay = normalizeName(text) ?? '';
  let best: { id: string; length: number } | null = null;
  for (const r of rows ?? []) {
    for (const n of names(r)) {
      if (n.length >= 4 && hay.includes(n) && (!best || n.length > best.length)) best = { id: r.id, length: n.length };
    }
  }
  return best?.id ?? null;
}

/**
 * A list entry for a name printed on the invoice: same name or other name, else one that starts
 * with it or that it starts with ("Broadway Limited" ↔ "Broadway Limited Imports").
 */
export function matchRef(rows: RefRow[] | undefined, printed: string | null): string | null {
  const want = normalizeName(printed);
  if (!want || !rows) return null;
  const exact = rows.find((r) => names(r).includes(want));
  if (exact) return exact.id;
  const near = rows.filter((r) => names(r).some((n) => n.length >= 4 && (n.startsWith(want) || want.startsWith(n))));
  return near.length === 1 ? (near[0]?.id ?? null) : null;
}

/** A road name by its reporting mark (ACFX, SHPX). */
export function matchRoadName(rows: RefRow[] | undefined, mark: string | null): string | null {
  if (!mark || !rows) return null;
  const want = mark.toUpperCase();
  const hits = rows.filter((r) => typeof r.reportingMark === 'string' && r.reportingMark.toUpperCase() === want);
  return hits.length === 1 ? (hits[0]?.id ?? null) : null;
}

/**
 * An item already entered for this invoice line: same catalog number (and maker, when both are
 * known), not part of a set, and not taken by another line. A preorder comes first, then an item
 * on no order; a road number breaks ties.
 */
export function matchItem(items: ItemSummary[] | undefined, line: InvoiceLine, taken: Set<string>): string | null {
  const catalog = normalizeCode(line.catalogNumber);
  if (!catalog || !items) return null;
  const maker = normalizeName(line.maker);
  const hits = items.filter((i) => {
    if (i.partOfItemId || taken.has(i.id) || normalizeCode(i.catalogNumber) !== catalog) return false;
    if (i.status !== 'preordered' && i.status !== 'owned' && i.status !== 'wishlist') return false;
    const theirs = normalizeName(i.manufacturerName);
    return !maker || !theirs || theirs.startsWith(maker) || maker.startsWith(theirs);
  });
  const road = normalizeCode(line.roadNumber);
  const rank = (i: ItemSummary) =>
    (i.status === 'preordered' ? 0 : i.purchase ? 4 : 2) + (road && normalizeCode(i.roadNumber) === road ? 0 : 1);
  return hits.sort((a, b) => rank(a) - rank(b))[0]?.id ?? null;
}

/** The parts of an order line a second invoice compares (Codex review #35). */
/**
 * Whether an invoice line reads like sectional track (Unitrack, a turnout, a straight), so its
 * New item starts as Track (§13 2026-12-11, T6). Only a starting guess: the dialog can change it.
 */
export function looksLikeTrack(text: string): boolean {
  return /\b(unitrack|track|turnouts?|straights?|curves?|crossings?|bumpers?|rerailers?|feeders?)\b/i.test(text);
}

export interface FillLine {
  key: string;
  kind: string;
  itemId: string | null;
  expenseCategoryId: string | null;
  description: string;
  quantity: number;
  totalMinor: number | null;
}

/**
 * The lines to keep when another invoice is read: drops the lines the last invoice added
 * (`added`, as it added them) unless they've been changed since, and empty item lines.
 * Everything else (typed by hand, changed, or items made from the invoice) stays.
 */
export function linesKeptForNewInvoice<L extends FillLine>(lines: L[], added: ReadonlyMap<string, FillLine>): L[] {
  const unchanged = (l: L) => {
    const was = added.get(l.key);
    return (
      !!was &&
      was.kind === l.kind &&
      was.itemId === l.itemId &&
      was.expenseCategoryId === l.expenseCategoryId &&
      was.description === l.description &&
      was.quantity === l.quantity &&
      was.totalMinor === l.totalMinor
    );
  };
  return lines.filter((l) => !unchanged(l) && !(l.kind === 'item' && !l.itemId && l.totalMinor == null));
}
