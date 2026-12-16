// The offline copy for a train show (roadmap 3.2, decided 2026-11-27): everything you'd
// check at a table with no signal. Owned, preordered and wishlist items (sets too, and the
// items in them), with the names a person reads, wishlist max prices, the primary photo's
// attachment id (the app fetches thumbnails separately, if the user chose photos) and the
// product's barcodes (for scanning, 3.5). Normalized catalog and road numbers come with
// it, so offline search matches the way the server does. Track lots with no pieces left are
// left out, as on the insurance list. Purchases recorded at a show (quick-add drafts waiting for
// approval at home) are in it too, counted as owned, and an item's own scanned box barcode joins
// its product's codes as a search hint (pre-beta review 2026-12-10): never written to the
// product, scans are hints. Items for sale carry their asking price and public sale note (FS3,
// approved 2026-12-14), so at your own show table the phone shows what you're asking.

import type { Db } from '@railtally/db';
import { collections, items as itemsTable, productIdentifiers } from '@railtally/db/schema';
import type { Category, ItemStatus } from '@railtally/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { BarcodePrefixRule } from './barcode-guess.ts';
import { listItemSummaries } from './items/summaries.ts';
import { messageText } from './messages.ts';
import { barcodeScanKeys, normalizeCatalogNumber, normalizeName, normalizeRoadNumber } from './normalize.ts';
import { type CollectionPrefixRule, collectionPrefixRules } from './prefix-rules.ts';
import { listTrackLots } from './track/service.ts';

export const SHOW_STATUSES = ['owned', 'preordered', 'wishlist'] as const satisfies readonly ItemStatus[];

export interface ShowItem {
  id: string;
  status: (typeof SHOW_STATUSES)[number];
  category: Category;
  /** A set (its items are listed too, with `partOfSetId`). */
  isSet: boolean;
  partOfSetId: string | null;
  name: string;
  nameNorm: string;
  manufacturer: string | null;
  catalogNumber: string | null;
  catalogNumberNorm: string | null;
  scale: string | null;
  road: string | null;
  reportingMark: string | null;
  roadNumber: string | null;
  roadNumberNorm: string | null;
  etaOn: string | null;
  etaPrecision: string | null;
  wishlistMaxPriceMinor: number | null;
  wishlistCurrency: string | null;
  wishlistPriority: number | null;
  /** Owned items for sale (FS3): the asking price and the public sale note; null otherwise. */
  forSale: boolean;
  askingPriceMinor: number | null;
  askingCurrency: string | null;
  saleNote: string | null;
  /** Attachment id of the primary photo (thumbnail at /attachments/:id/file?thumb=1). */
  photoId: string | null;
  /** UPC/EAN/JAN codes and maker's codes of its product, and barcodeScanKeys of its unconfirmed box code. */
  barcodes: string[];
}

export interface ShowSnapshot {
  collectionId: string;
  collectionName: string;
  currency: string;
  generatedAt: number;
  items: ShowItem[];
  /**
   * The community catalog's barcode prefix rules as this collection sees them (prefix-rules.ts),
   * so a scan nobody knows can still suggest a maker at a show with no signal. Empty while
   * community catalog lookups are off.
   */
  barcodePrefixes: CollectionPrefixRule[];
}

// mfr_sku too: a box code that is no UPC/EAN/JAN is confirmed as a maker's code (barcodeKind),
// and must still be found by a scan at a show after that (Codex H1).
const BARCODE_KINDS = ['upc', 'ean', 'jan', 'mfr_sku'] as const;

export function showSnapshot(
  db: Db,
  collectionId: string,
  prefixRules: readonly BarcodePrefixRule[] = [],
): ShowSnapshot {
  const collection = db
    .select({ name: collections.name, currency: collections.baseCurrency })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();

  const summaries: ReturnType<typeof listItemSummaries> = [];
  for (let offset = 0; ; offset += 1000) {
    const page = listItemSummaries(db, collectionId, { status: [...SHOW_STATUSES, 'draft'], limit: 1000, offset });
    summaries.push(...page);
    if (page.length < 1000) break;
  }

  const emptyLots = new Set(
    listTrackLots(db, collectionId)
      .filter((l) => l.totalPieces <= 0)
      .map((l) => l.itemId),
  );
  // Where each item's draft came from, and the box barcode scanned for it.
  const own = new Map<string, { draftSource: string | null; boxBarcode: string | null }>();
  const ids = summaries.map((s) => s.id);
  for (let i = 0; i < ids.length; i += 500) {
    for (const r of db
      .select({ id: itemsTable.id, draftSource: itemsTable.draftSource, boxBarcode: itemsTable.boxBarcode })
      .from(itemsTable)
      .where(and(eq(itemsTable.collectionId, collectionId), inArray(itemsTable.id, ids.slice(i, i + 500))))
      .all()) {
      own.set(r.id, { draftSource: r.draftSource, boxBarcode: r.boxBarcode });
    }
  }
  const kept = summaries.filter(
    (s) => !emptyLots.has(s.id) && (s.status !== 'draft' || own.get(s.id)?.draftSource === 'quick_add'),
  );
  const productIds = [...new Set(kept.map((s) => s.productId).filter((x): x is string => !!x))];
  const barcodes = new Map<string, string[]>();
  for (let i = 0; i < productIds.length; i += 500) {
    for (const r of db
      .select({ productId: productIdentifiers.productId, value: productIdentifiers.valueNorm })
      .from(productIdentifiers)
      .where(
        and(
          eq(productIdentifiers.collectionId, collectionId),
          inArray(productIdentifiers.productId, productIds.slice(i, i + 500)),
          inArray(productIdentifiers.kind, [...BARCODE_KINDS]),
        ),
      )
      .all()) {
      barcodes.set(r.productId, [...(barcodes.get(r.productId) ?? []), r.value]);
    }
  }

  return {
    collectionId,
    collectionName: collection?.name ?? '',
    currency: collection?.currency ?? 'USD',
    generatedAt: Date.now(),
    barcodePrefixes: collectionPrefixRules(db, collectionId, prefixRules),
    items: kept.map((s) => {
      const name = s.displayName ?? s.productName ?? messageText('common.unnamedItem');
      // The four sale fields go together, and only for an owned item (FS3).
      const forSale = s.forSale && s.status === 'owned';
      return {
        id: s.id,
        // A show purchase waiting for approval at home is bought: it counts as owned.
        status: (s.status === 'draft' ? 'owned' : s.status) as ShowItem['status'],
        category: s.category,
        isSet: s.role === 'pack',
        partOfSetId: s.partOfItemId,
        name,
        nameNorm: normalizeName(name) ?? '',
        manufacturer: s.manufacturerName,
        catalogNumber: s.catalogNumber,
        catalogNumberNorm: normalizeCatalogNumber(s.catalogNumber),
        scale: s.scaleName,
        road: s.roadName,
        reportingMark: s.letteredMark ?? s.reportingMark,
        roadNumber: s.roadNumber,
        roadNumberNorm: normalizeRoadNumber(s.roadNumber),
        etaOn: s.etaOn,
        etaPrecision: s.etaPrecision,
        wishlistMaxPriceMinor: s.wishlistMaxPriceMinor,
        wishlistCurrency: s.wishlistCurrency,
        wishlistPriority: s.wishlistPriority,
        forSale,
        askingPriceMinor: forSale ? s.askingPriceMinor : null,
        askingCurrency: forSale ? s.askingCurrency : null,
        saleNote: forSale ? s.saleNote : null,
        photoId: s.primaryPhotoId,
        barcodes: withBoxBarcode(
          s.productId ? (barcodes.get(s.productId) ?? []) : [],
          barcodeScanKeys(own.get(s.id)?.boxBarcode ?? null),
        ),
      };
    }),
  };
}

function withBoxBarcode(codes: string[], box: string[]): string[] {
  return [...new Set([...codes, ...box])];
}
