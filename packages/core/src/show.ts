// The offline copy for a train show (roadmap 3.2, decided 2026-11-27): everything you'd
// check at a table with no signal. Owned, preordered and wishlist items (sets too, and the
// items in them), with the names a person reads, wishlist max prices, the primary photo's
// attachment id (the app fetches thumbnails separately, if the user chose photos) and the
// product's barcodes (for scanning, 3.5). Normalized catalog and road numbers come with
// it, so offline search matches the way the server does. Track lots with no pieces left are
// left out, as on the insurance list.

import type { Db } from '@railtally/db';
import { collections, productIdentifiers } from '@railtally/db/schema';
import type { Category, ItemStatus } from '@railtally/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { listItemSummaries } from './items/summaries.ts';
import { messageText } from './messages.ts';
import { normalizeCatalogNumber, normalizeName, normalizeRoadNumber } from './normalize.ts';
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
  /** Attachment id of the primary photo (thumbnail at /attachments/:id/file?thumb=1). */
  photoId: string | null;
  /** UPC/EAN/JAN codes of its product, normalized. */
  barcodes: string[];
}

export interface ShowSnapshot {
  collectionId: string;
  collectionName: string;
  currency: string;
  generatedAt: number;
  items: ShowItem[];
}

const BARCODE_KINDS = ['upc', 'ean', 'jan'] as const;

export function showSnapshot(db: Db, collectionId: string): ShowSnapshot {
  const collection = db
    .select({ name: collections.name, currency: collections.baseCurrency })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();

  const summaries: ReturnType<typeof listItemSummaries> = [];
  for (let offset = 0; ; offset += 1000) {
    const page = listItemSummaries(db, collectionId, { status: [...SHOW_STATUSES], limit: 1000, offset });
    summaries.push(...page);
    if (page.length < 1000) break;
  }

  const emptyLots = new Set(
    listTrackLots(db, collectionId)
      .filter((l) => l.totalPieces <= 0)
      .map((l) => l.itemId),
  );
  const kept = summaries.filter((s) => !emptyLots.has(s.id));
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
    items: kept.map((s) => {
      const name = s.displayName ?? s.productName ?? messageText('common.unnamedItem');
      return {
        id: s.id,
        status: s.status as ShowItem['status'],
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
        photoId: s.primaryPhotoId,
        barcodes: s.productId ? (barcodes.get(s.productId) ?? []) : [],
      };
    }),
  };
}
