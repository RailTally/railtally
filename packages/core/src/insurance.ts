// The insurance report (roadmap 2.10, decided 2026-11-26): what the server turns into a PDF,
// a CSV and a ZIP with photos and receipts. Core gathers and values the rows; the files are
// written by the server.
//
//  - Items: owned by default (preordered can be added), optionally one category or location;
//    grouped by category, then by name and road number.
//    A pack's box is left out: its cost is already shared across the items in it. So is a
//    track lot with no pieces left (decided 2026-11-27): nothing to insure.
//  - Value per item, for each chosen kind (replacement, actual cash or both): the item's
//    current valuation of that kind; else what it cost (marked "cost, no valuation") so the
//    total isn't missing it; else no value (counted separately).
//  - Totals per category and overall, in the collection's currency. A valuation in another
//    currency is listed but left out of the totals (on-screen entry is always in the base
//    currency, so this only happens with imported or API data).
//  - Photos are each item's image attachments, primary first. Receipts are the item's own
//    invoice/appraisal files plus the files on the purchase order it is on, each order once.

import type { Db } from '@railtally/db';
import { collections } from '@railtally/db/schema';
import type { Category, ItemStatus } from '@railtally/shared';
import { CATEGORIES } from '@railtally/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { id } from './common.ts';
import { CoreError } from './errors.ts';
import { listAttachments } from './files/service.ts';
import { listItems } from './items/service.ts';
import { listItemSummaries } from './items/summaries.ts';
import { currentValues } from './items/valuations.ts';
import { messageText, msg } from './messages.ts';
import { itemCost } from './orders/cost.ts';
import { getItemPurchase } from './orders/service.ts';
import { listTrackLots } from './track/service.ts';
import { parseInput } from './validation.ts';

export const INSURANCE_VALUE_KINDS = ['replacement', 'actual_cash'] as const;
export type InsuranceValueKind = (typeof INSURANCE_VALUE_KINDS)[number];

export const InsuranceOptions = z.strictObject({
  values: z.enum(['replacement', 'actual_cash', 'both']).default('replacement'),
  includePreordered: z.boolean().default(false),
  category: z.enum(CATEGORIES).optional(),
  locationId: id.optional(),
});
export type InsuranceOptionsInput = z.input<typeof InsuranceOptions>;

export interface InsuranceValue {
  amountMinor: number | null;
  currency: string;
  /** Where the figure came from. */
  basis: 'valuation' | 'cost' | 'none';
  asOfOn: string | null;
  source: string | null;
  sourceUrl: string | null;
}

export interface InsuranceFile {
  attachmentId: string;
  sha256: string;
  mimeType: string;
  filename: string | null;
  hasThumbnail: boolean;
}

export interface InsuranceRow {
  /** 1-based; photo folders in the ZIP start with it so they match the PDF. */
  number: number;
  itemId: string;
  category: Category;
  status: ItemStatus;
  description: string;
  manufacturer: string | null;
  catalogNumber: string | null;
  scale: string | null;
  road: string | null;
  roadNumber: string | null;
  serialNumber: string | null;
  conditionGrade: number | null;
  location: string | null;
  acquiredOn: string | null;
  costMinor: number | null;
  values: Partial<Record<InsuranceValueKind, InsuranceValue>>;
  photos: InsuranceFile[];
  /** Item-level receipts and appraisals. */
  receipts: InsuranceFile[];
  /** The purchase order it is on (its receipts are in `orders`). */
  orderId: string | null;
}

export interface InsuranceOrder {
  orderId: string;
  label: string;
  files: InsuranceFile[];
}

export interface InsuranceTotals {
  items: number;
  /** Sum per kind in the base currency, and how many items each basis covered. */
  byKind: Partial<Record<InsuranceValueKind, { totalMinor: number; valued: number; atCost: number; none: number }>>;
}

export interface InsuranceReport {
  collectionName: string;
  currency: string;
  generatedAt: number;
  kinds: InsuranceValueKind[];
  filters: { includePreordered: boolean; category: Category | null; locationId: string | null };
  rows: InsuranceRow[];
  orders: InsuranceOrder[];
  totals: InsuranceTotals;
  byCategory: Partial<Record<Category, InsuranceTotals>>;
}

const RECEIPT_TAGS = new Set(['invoice', 'appraisal']);

function fileOf(l: ReturnType<typeof listAttachments>[number]): InsuranceFile {
  return {
    attachmentId: l.attachment.id,
    sha256: l.attachment.sha256,
    mimeType: l.attachment.mimeType,
    filename: l.attachment.originalFilename,
    hasThumbnail: l.attachment.hasThumbnail,
  };
}

function emptyTotals(kinds: InsuranceValueKind[]): InsuranceTotals {
  return {
    items: 0,
    byKind: Object.fromEntries(kinds.map((k) => [k, { totalMinor: 0, valued: 0, atCost: 0, none: 0 }])),
  };
}

function addTo(t: InsuranceTotals, row: InsuranceRow, currency: string) {
  t.items++;
  for (const [kind, v] of Object.entries(row.values) as [InsuranceValueKind, InsuranceValue][]) {
    const k = t.byKind[kind];
    if (!k) continue;
    if (v.basis === 'none' || v.amountMinor === null) k.none++;
    else {
      if (v.basis === 'valuation') k.valued++;
      else k.atCost++;
      if (v.currency === currency) k.totalMinor += v.amountMinor;
    }
  }
}

export function insuranceReport(db: Db, collectionId: string, input: unknown = {}): InsuranceReport {
  const opts = parseInput(InsuranceOptions, input);
  const collection = db.select().from(collections).where(eq(collections.id, collectionId)).get();
  if (!collection) throw new CoreError('not_found', msg('insurance.suchCollection'));
  const currency = collection.baseCurrency;
  const kinds: InsuranceValueKind[] = opts.values === 'both' ? ['replacement', 'actual_cash'] : [opts.values];
  const status: ItemStatus[] = opts.includePreordered ? ['owned', 'preordered'] : ['owned'];
  const listOpts = { status, category: opts.category, locationId: opts.locationId };

  // Every item, not just the first page: list calls return at most 1000 at a time.
  const all = <T>(page: (offset: number) => T[]): T[] => {
    const out: T[] = [];
    for (let offset = 0; ; offset += 1000) {
      const got = page(offset);
      out.push(...got);
      if (got.length < 1000) return out;
    }
  };
  // Grouped by category in the usual order, then by name, so the PDF reads like a schedule.
  const label = (x: { displayName: string | null; productName: string | null }) =>
    (x.displayName ?? x.productName ?? '').toLowerCase();
  const emptyLots = new Set(
    listTrackLots(db, collectionId)
      .filter((l) => l.totalPieces <= 0)
      .map((l) => l.itemId),
  );
  const summaries = all((offset) => listItemSummaries(db, collectionId, { ...listOpts, limit: 1000, offset }))
    .filter((s) => s.role !== 'pack' && !emptyLots.has(s.id))
    .sort(
      (a, b) =>
        CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) ||
        label(a).localeCompare(label(b)) ||
        (a.roadNumber ?? '').localeCompare(b.roadNumber ?? '', undefined, { numeric: true }),
    );
  const rowsById = new Map(
    all((offset) => listItems(db, collectionId, { ...listOpts, limit: 1000, offset })).map((r) => [r.id, r]),
  );
  const values = currentValues(
    db,
    collectionId,
    summaries.map((s) => s.id),
  );

  const orders = new Map<string, InsuranceOrder>();
  const rows: InsuranceRow[] = summaries.map((s, i) => {
    const cost = itemCost(db, collectionId, s.id);
    const costMinor = cost.totalMinor;
    const current = values.get(s.id) ?? {};
    const valueFor = (kind: InsuranceValueKind): InsuranceValue => {
      const v = current[kind];
      if (v)
        return {
          amountMinor: v.amountMinor,
          currency: v.currency,
          basis: 'valuation',
          asOfOn: v.asOfOn,
          source: v.source,
          sourceUrl: v.sourceUrl,
        };
      return {
        amountMinor: costMinor,
        currency,
        basis: costMinor === null ? 'none' : 'cost',
        asOfOn: null,
        source: null,
        sourceUrl: null,
      };
    };

    const files = listAttachments(db, collectionId, 'item', s.id);
    const purchase = getItemPurchase(db, collectionId, s.id);
    if (purchase && !orders.has(purchase.orderId)) {
      const orderFiles = listAttachments(db, collectionId, 'order', purchase.orderId).map(fileOf);
      if (orderFiles.length) {
        orders.set(purchase.orderId, {
          orderId: purchase.orderId,
          label: [purchase.orderedOn, purchase.retailerName, purchase.orderNumber && `#${purchase.orderNumber}`]
            .filter(Boolean)
            .join(' '),
          files: orderFiles,
        });
      }
    }
    const road = s.roadName ? (s.reportingMark ? `${s.roadName} (${s.reportingMark})` : s.roadName) : null;
    return {
      number: i + 1,
      itemId: s.id,
      category: s.category,
      status: s.status,
      description: s.displayName ?? s.productName ?? messageText('common.unnamedItem'),
      manufacturer: s.manufacturerName,
      catalogNumber: s.catalogNumber,
      scale: s.scaleName,
      road,
      roadNumber: s.roadNumber,
      serialNumber: rowsById.get(s.id)?.serialNumber ?? null,
      conditionGrade: s.conditionGrade,
      location: s.locationName,
      acquiredOn: s.acquiredOn,
      costMinor,
      values: Object.fromEntries(kinds.map((k) => [k, valueFor(k)])),
      photos: files.filter((l) => l.attachment.mimeType.startsWith('image/') && !RECEIPT_TAGS.has(l.tag)).map(fileOf),
      receipts: files.filter((l) => RECEIPT_TAGS.has(l.tag)).map(fileOf),
      orderId: purchase?.orderId ?? null,
    };
  });

  const totals = emptyTotals(kinds);
  const byCategory: InsuranceReport['byCategory'] = {};
  for (const row of rows) {
    addTo(totals, row, currency);
    const t = byCategory[row.category] ?? emptyTotals(kinds);
    byCategory[row.category] = t;
    addTo(t, row, currency);
  }

  return {
    collectionName: collection.name,
    currency,
    generatedAt: Date.now(),
    kinds,
    filters: {
      includePreordered: opts.includePreordered,
      category: opts.category ?? null,
      locationId: opts.locationId ?? null,
    },
    rows,
    orders: [...orders.values()],
    totals,
    byCategory,
  };
}
