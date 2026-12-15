// Show mode search (roadmap 3.3, decided 2026-11-27) over the device's offline copy.
// Every word typed must appear somewhere in the item: name, maker, road, reporting mark,
// catalog number, road number or barcode, compared with core's normalize rules (so
// "176-8521" finds "1768521" and "NS 76430" finds road number 76430). Items whose catalog
// number, road number or barcode equals a typed word count as exact and come first.

import { normalizeBarcode, normalizeCode, normalizeName } from '@railtally/core/normalize';
import type { ShowItem } from './offline.ts';

export interface ShowResult {
  item: ShowItem;
  /** A typed word equals its catalog number, road number or a barcode. */
  exact: boolean;
  /** Both its catalog number and its road number were typed. */
  exactModelAndNumber: boolean;
}

export interface OwnedWarning {
  level: 'exact' | 'similar';
  /** Whether what you have is owned, or only on preorder (the banner says which). */
  holding: 'owned' | 'preordered';
  owned: number;
  preordered: number;
  wishlist: number;
}

const STATUS_ORDER = { owned: 0, preordered: 1, wishlist: 2 } as const;

function haystack(i: ShowItem): string {
  return [
    i.nameNorm,
    normalizeName(i.manufacturer),
    normalizeName(i.road),
    normalizeCode(i.reportingMark),
    i.catalogNumberNorm,
    i.roadNumberNorm,
    ...i.barcodes,
  ]
    .filter(Boolean)
    .join('|');
}

const cache = new WeakMap<ShowItem, string>();

export function searchShow(items: ShowItem[], query: string, limit = 60): ShowResult[] {
  const words = query
    .split(/\s+/)
    .map((w) => ({ name: normalizeName(w), code: normalizeCode(w) }))
    .filter((w): w is { name: string; code: string } => !!w.name && !!w.code);
  if (words.length === 0) return [];
  const out: ShowResult[] = [];
  for (const item of items) {
    let hay = cache.get(item);
    if (hay === undefined) {
      hay = haystack(item);
      cache.set(item, hay);
    }
    if (!words.every((w) => hay.includes(w.name) || hay.includes(w.code))) continue;
    const codes = words.map((w) => w.code);
    const catalog = !!item.catalogNumberNorm && codes.includes(item.catalogNumberNorm);
    const road = !!item.roadNumberNorm && codes.includes(item.roadNumberNorm);
    const barcode = item.barcodes.some((b) => codes.includes(b));
    out.push({ item, exact: catalog || road || barcode, exactModelAndNumber: catalog && road });
  }
  out.sort(
    (a, b) =>
      Number(b.exactModelAndNumber) - Number(a.exactModelAndNumber) ||
      Number(b.exact) - Number(a.exact) ||
      STATUS_ORDER[a.item.status] - STATUS_ORDER[b.item.status] ||
      a.item.name.localeCompare(b.item.name, undefined, { numeric: true }),
  );
  return out.slice(0, limit);
}

/** The banner over the results: what you already have among them. */
export function ownedWarning(results: ShowResult[]): OwnedWarning | null {
  const held = results.filter((r) => r.item.status !== 'wishlist');
  if (held.length === 0) return null;
  const count = (s: ShowItem['status']) => results.filter((r) => r.item.status === s).length;
  const exact = held.filter((r) => r.exactModelAndNumber);
  const deciding = exact.length > 0 ? exact : held;
  return {
    level: exact.length > 0 ? 'exact' : 'similar',
    holding: deciding.some((r) => r.item.status === 'owned') ? 'owned' : 'preordered',
    owned: count('owned'),
    preordered: count('preordered'),
    wishlist: count('wishlist'),
  };
}

export function wishlistItems(items: ShowItem[]): ShowItem[] {
  return items
    .filter((i) => i.status === 'wishlist')
    .sort(
      (a, b) =>
        (a.wishlistPriority ?? 99) - (b.wishlistPriority ?? 99) ||
        a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
}

/**
 * Items whose product carries this barcode (UPC/EAN/JAN compared as GTIN-14, so a 12- and a
 * 13-digit scan of the same box match), or this maker's code (a 10-digit Micro-Trains box code). Owned first. A hint only: cases get swapped.
 */
export function scanShow(items: ShowItem[], code: string): ShowResult[] {
  // A maker's code is kept by normalizeCode (letters too); a UPC/EAN/JAN by normalizeBarcode.
  // A scan with letters is only a maker's code: the digits pulled out of it must not match an
  // unrelated numeric code ("AB-1234" is not "1234", Codex J1).
  const norms = [/\p{L}/u.test(code) ? null : normalizeBarcode(code), normalizeCode(code)].filter(
    (n): n is string => n !== null,
  );
  if (norms.length === 0) return [];
  return items
    .filter((i) => i.barcodes.some((b) => norms.includes(b)))
    .map((item) => ({ item, exact: true, exactModelAndNumber: false }))
    .sort(
      (a, b) => STATUS_ORDER[a.item.status] - STATUS_ORDER[b.item.status] || a.item.name.localeCompare(b.item.name),
    );
}
