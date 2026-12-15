// CSV exports and "Export everything" (decided 2026-12-15).
//
// The items and orders CSVs are what the list screens' "Export CSV" buttons download. "Export
// everything" puts them in one ZIP with an order-lines CSV, every photo, receipt and other file
// kept on items and orders, a files.csv index and a README, so a collection can be read without
// RailTally: spreadsheets and plain files. It is not a backup (archives are; they restore).
//
// The ZIP is streamed with the archive's ZipWriter (ZIP64 when needed): photos are kept as taken,
// so a big collection can pass 4 GB, and only one file is in memory at a time.

import {
  getItem,
  getOrder,
  getSettings,
  hasEquipmentDetails,
  itemCost,
  type LinkView,
  listAttachments,
  listItemSummaries,
  listItems,
  listOrders,
  listReference,
  messageText as T,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { type CsvCell, toCsv } from '@railtally/importers';
import { type Category, conditionLabel, type ItemStatus } from '@railtally/shared';
import type { FileStore } from './files/store.ts';
import { safeName } from './insurance-export.ts';
import { ZipWriter } from './zip-writer.ts';

/** The list functions return at most this many rows at a time. */
const PAGE = 1000;

/** Every row, a page at a time: an export never stops at the first page (L2 review C1). */
function allPages<T>(page: (offset: number) => T[]): T[] {
  const out: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const rows = page(offset);
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

export const money = (minor: number | null | undefined, currency: string | null | undefined) => {
  if (minor == null || !currency) return null;
  const digits =
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  return (minor / 10 ** digits).toFixed(digits);
};

export interface ItemFilters {
  status?: ItemStatus[];
  category?: Category;
  locationId?: string;
  tagId?: string;
  seriesId?: string;
  forSale?: boolean;
  q?: string;
}

/** The items CSV. Headers stay English: the import screen recognises them on re-import. */
export function itemsCsv(db: Db, collectionId: string, opts: ItemFilters = {}): string {
  const scale = getSettings(db, collectionId)['display.condition_scale'];
  const full = new Map(
    allPages((offset) => listItems(db, collectionId, { ...opts, limit: PAGE, offset })).map((i) => [i.id, i]),
  );
  // Car details, so the export can be filled in and re-imported with "Update existing items".
  const refNames = (kind: 'car_type' | 'coupler_type') =>
    new Map(listReference(db, collectionId, kind, { includeHidden: true }).map((r) => [r.id, r.name]));
  const carTypes = refNames('car_type');
  const couplers = refNames('coupler_type');
  const rows = allPages((offset) => listItemSummaries(db, collectionId, { ...opts, limit: PAGE, offset })).map((s) => {
    const i = full.get(s.id);
    const cost = itemCost(db, collectionId, s.id);
    const eq = (hasEquipmentDetails(s.category) ? (getItem(db, collectionId, s.id).equipment ?? {}) : {}) as Record<
      string,
      unknown
    >;
    return [
      s.displayName,
      s.category,
      s.status,
      s.manufacturerName,
      s.catalogNumber,
      s.scaleName,
      s.roadName,
      s.reportingMark,
      s.roadNumber,
      s.locationName,
      conditionLabel(s.conditionGrade, scale),
      i?.serialNumber,
      i?.acquiredOn,
      money(cost.totalMinor, cost.currency),
      cost.totalMinor == null ? null : cost.currency,
      cost.estimated ? 'yes' : null,
      s.forSale,
      money(s.askingPriceMinor, s.askingCurrency),
      s.askingPriceMinor == null ? null : s.askingCurrency,
      s.saleNote,
      typeof eq.carTypeId === 'string' ? (carTypes.get(eq.carTypeId) ?? null) : null,
      typeof eq.couplerTypeId === 'string' ? (couplers.get(eq.couplerTypeId) ?? null) : null,
      (eq.weightG as number | null | undefined) ?? null,
      (eq.lengthScaleFt as number | null | undefined) ?? null,
      i?.notes,
      s.id,
    ];
  });
  const header = [
    'Name',
    'Category',
    'Status',
    'Manufacturer',
    'Catalog number',
    'Scale',
    'Road name',
    'Reporting mark',
    'Road number',
    'Location',
    'Condition',
    'Serial number',
    'Acquired',
    'Cost',
    'Currency',
    'Cost is estimate',
    'For sale',
    'Asking price',
    'Asking currency',
    'Sale note',
    'Car type',
    'Couplers',
    'Weight (g)',
    'Length (scale ft)',
    'Notes',
    'RailTally ID',
  ];
  return toCsv(header, rows);
}

function sellerNames(db: Db, collectionId: string): Map<string, string> {
  return new Map(listReference(db, collectionId, 'retailer', { includeHidden: true }).map((r) => [r.id, r.name]));
}

function allOrders(db: Db, collectionId: string) {
  return allPages((offset) => listOrders(db, collectionId, { limit: PAGE, offset }));
}

/** The orders CSV: one row per purchase or sale. */
export function ordersCsv(db: Db, collectionId: string): string {
  const sellers = sellerNames(db, collectionId);
  const rows = allOrders(db, collectionId).map((o) => [
    o.orderedOn,
    o.direction,
    o.retailerId ? sellers.get(o.retailerId) : null,
    o.orderNumber,
    o.status,
    money(o.subtotalMinor, o.currency),
    money(o.shippingMinor, o.currency),
    money(o.taxMinor, o.currency),
    money(o.feesMinor, o.currency),
    money(o.discountMinor, o.currency),
    money(o.totalMinor, o.currency),
    o.currency,
    o.notes,
    o.id,
  ]);
  const header = [
    'Date',
    'Purchase or sale',
    'Seller or buyer',
    'Order number',
    'Status',
    'Subtotal',
    'Shipping',
    'Tax',
    'Fees',
    'Discount',
    'Total',
    'Currency',
    'Notes',
    'RailTally ID',
  ];
  return toCsv(header, rows);
}

/** One row per order line, with the item's RailTally ID, so orders can be matched to items. */
export function orderLinesCsv(db: Db, collectionId: string): string {
  const sellers = sellerNames(db, collectionId);
  const rows: CsvCell[][] = [];
  for (const o of allOrders(db, collectionId)) {
    const order = getOrder(db, collectionId, o.id);
    for (const l of order.lines)
      rows.push([
        o.orderedOn,
        o.direction,
        o.retailerId ? sellers.get(o.retailerId) : null,
        o.orderNumber,
        l.lineNo,
        l.kind,
        l.description ?? l.itemName,
        l.quantity,
        money(l.unitPriceMinor, o.currency),
        money(l.lineTotalMinor, o.currency),
        money(l.costMinor, o.currency),
        o.currency,
        l.itemId,
        o.id,
      ]);
  }
  const header = [
    'Order date',
    'Purchase or sale',
    'Seller or buyer',
    'Order number',
    'Line',
    'Kind',
    'Description',
    'Quantity',
    'Unit price',
    'Line total',
    'Cost with shipping, tax, fees and discount',
    'Currency',
    'Item RailTally ID',
    'Order RailTally ID',
  ];
  return toCsv(header, rows);
}

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
};

const RECEIPT_TAGS = new Set(['invoice', 'appraisal']);

/** Where a file kept on an item goes: photos, receipts or other files. */
function itemShelf(l: LinkView): 'photos' | 'receipts/items' | 'other-files' {
  if (RECEIPT_TAGS.has(l.tag)) return 'receipts/items';
  if (l.attachment.mimeType.startsWith('image/')) return 'photos';
  return 'other-files';
}

/** "01 front.jpg": numbered so two files with the same name never clash. */
function fileName(l: LinkView, index: number): string {
  const ext = EXT[l.attachment.mimeType] ?? l.attachment.originalFilename?.match(/\.([A-Za-z0-9]{1,5})$/)?.[1] ?? 'bin';
  const base = l.attachment.originalFilename
    ? safeName(l.attachment.originalFilename.replace(/\.[A-Za-z0-9]+$/, ''), 50)
    : 'file';
  return `${String(index + 1).padStart(2, '0')} ${base}.${ext.toLowerCase()}`;
}

/** "GP38-2 Geep (0193a1b2)": a readable name plus the start of the RailTally ID, which is unique. */
const folderName = (name: string, id: string) => `${safeName(name, 60)} (${id.replace(/-/g, '').slice(-8)})`;

/**
 * Writes the whole "Export everything" ZIP through `write` (which resolves when more may follow).
 * Returns how many files RailTally has a record of but couldn't read from disk.
 */
export async function writeEverythingZip(
  db: Db,
  collectionId: string,
  files: FileStore,
  write: (bytes: Uint8Array) => Promise<void>,
  opts: { today: string; zip64Always?: boolean },
): Promise<{ missing: number }> {
  const zip = new ZipWriter(write, opts.zip64Always);
  const text = (s: string) => new TextEncoder().encode(s);
  const index: CsvCell[][] = [];
  let missing = 0;
  const put = async (path: string, l: LinkView, belongsTo: 'item' | 'order', name: string, id: string) => {
    const bytes = await files.read(l.attachment.sha256);
    if (bytes) await zip.add(path, bytes, !l.attachment.mimeType.startsWith('image/'));
    else missing++;
    index.push([path, bytes ? null : 'missing', l.tag, belongsTo, name, id, l.attachment.originalFilename, l.caption]);
  };

  await zip.add('items.csv', text(itemsCsv(db, collectionId)), true);
  await zip.add('orders.csv', text(ordersCsv(db, collectionId)), true);
  await zip.add('order-lines.csv', text(orderLinesCsv(db, collectionId)), true);

  const items = allPages((offset) => listItemSummaries(db, collectionId, { limit: PAGE, offset }));
  for (const s of items) {
    const name = s.displayName ?? s.productName ?? T('common.unnamedItem');
    const links = listAttachments(db, collectionId, 'item', s.id);
    const counts = new Map<string, number>();
    for (const l of links) {
      const shelf = itemShelf(l);
      const n = counts.get(shelf) ?? 0;
      counts.set(shelf, n + 1);
      await put(`${shelf}/${folderName(name, s.id)}/${fileName(l, n)}`, l, 'item', name, s.id);
    }
  }
  const sellers = sellerNames(db, collectionId);
  for (const o of allOrders(db, collectionId)) {
    const label =
      [o.orderedOn, o.retailerId ? sellers.get(o.retailerId) : null, o.orderNumber && `#${o.orderNumber}`]
        .filter(Boolean)
        .join(' ') || 'order';
    for (const [i, l] of listAttachments(db, collectionId, 'order', o.id).entries())
      await put(`receipts/orders/${folderName(label, o.id)}/${fileName(l, i)}`, l, 'order', label, o.id);
  }

  await zip.add(
    'files.csv',
    text(
      toCsv(['File', 'Missing', 'Kind', 'Belongs to', 'Name', 'RailTally ID', 'Original file name', 'Caption'], index),
    ),
    true,
  );
  const readme = [
    T('server.everythingReadme.title', { date: opts.today }),
    '',
    T('server.everythingReadme.intro'),
    '',
    T('server.everythingReadme.items'),
    T('server.everythingReadme.orders'),
    T('server.everythingReadme.orderLines'),
    T('server.everythingReadme.files'),
    T('server.everythingReadme.photos'),
    T('server.everythingReadme.folders'),
    ...(missing ? ['', T('server.everythingReadme.missing', { count: missing })] : []),
    '',
    T('server.everythingReadme.backup'),
    '',
  ].join('\r\n');
  await zip.add('README.txt', text(readme), true);
  await zip.finish();
  return { missing };
}
