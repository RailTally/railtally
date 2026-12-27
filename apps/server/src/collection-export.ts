// CSV exports and "Export everything" (decided 2026-12-15).
//
// The items and orders CSVs are what the list screens' "Export CSV" buttons download. "Export
// everything" puts them in one ZIP with an order-lines CSV, every photo, receipt and other file
// kept on items and orders, a files.csv index and a README, so a collection can be read without
// RailTally: spreadsheets and plain files. It is not a backup (archives are; they restore).
//
// The ZIP is streamed with the archive's ZipWriter (ZIP64 when needed): a big collection can pass
// 4 GB, and only one file is in memory at a time. Photos are RailTally's stored copies (upright,
// metadata removed, at most 3000 px, JPEG or PNG; see files/images.ts), not the files as taken.
//
// Everything the ZIP lists (the CSVs and which files go where) is read in one go before the first
// byte is written (Codex adversarial review of 8c407f9): the database calls are synchronous, so no
// edit can land between them, and the ZIP can't name a receipt of an item its items.csv lacks. A
// file removed from disk while the download runs is counted as missing.

import {
  getItem,
  getOrder,
  getSettings,
  hasEquipmentDetails,
  itemCost,
  type LinkView,
  listAllServiceRecords,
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
  ownerMemberId?: string;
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
    // A sale's lines have no purchase cost (its "cost" would mix in the selling fees): their
    // cost columns stay empty and Proceeds says what each line brought in, after refunds.
    const sale = o.direction === 'sale';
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
        sale ? null : money(l.costMinor, o.currency),
        money(l.refundMinor, o.currency),
        sale ? null : money(l.costMinor - l.refundMinor, o.currency),
        sale ? money(l.proceedsMinor ?? 0, o.currency) : null,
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
    'Cost with shipping, tax, fees and discount, before refunds',
    'Refunds',
    'Cost after refunds',
    'Sale proceeds after fees and refunds',
    'Currency',
    'Item RailTally ID',
    'Order RailTally ID',
  ];
  return toCsv(header, rows);
}

/** service-records.csv: every service you recorded, with the model it was done on. */
function serviceRecordsCsv(db: Db, collectionId: string): string {
  const names = new Map(
    allPages((offset) => listItemSummaries(db, collectionId, { limit: PAGE, offset })).map((s) => [
      s.id,
      s.displayName ?? s.productName ?? T('common.unnamedItem'),
    ]),
  );
  // Records of items in the trash stay out, like the items themselves in items.csv.
  const rows: CsvCell[][] = listAllServiceRecords(db, collectionId)
    .filter((r) => names.has(r.itemId))
    .map((r) => [
      names.get(r.itemId) ?? null,
      r.doneOn,
      r.label,
      r.performedBy === 'third_party' ? r.performedByName : r.performedBy === 'member' ? 'member' : 'self',
      r.note,
      money(r.costMinor, r.costCurrency),
      r.costCurrency,
      r.itemId,
      r.id,
    ]);
  return toCsv(
    [
      'Item',
      'Done on',
      'What was done',
      'Done by',
      'Note',
      'Cost',
      'Currency',
      'Item RailTally ID',
      'Record RailTally ID',
    ],
    rows,
  );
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

/**
 * Folder names: "GP38-2 Geep (0193a1b2)", a readable name plus the end of the RailTally ID. Eight
 * characters of an ID can repeat, so a name already given to another item or order (compared
 * without case, as Windows and macOS do) gets the whole ID instead: two never share a folder.
 */
export function folderNames(): (name: string, id: string) => string {
  const taken = new Map<string, string>();
  return (name, id) => {
    const hex = id.replace(/-/g, '');
    for (const tail of [hex.slice(-8), hex]) {
      const folder = `${safeName(name, 60)} (${tail})`;
      const key = folder.toLowerCase();
      const owner = taken.get(key);
      if (owner === undefined || owner === id) {
        taken.set(key, id);
        return folder;
      }
    }
    // Only reached if two different IDs have the same 32 characters, which can't happen.
    throw new Error(`two records share the ID ${id}`);
  };
}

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
  // Read everything first, with no await in between (see the top of this file).
  const csvs = {
    items: itemsCsv(db, collectionId),
    orders: ordersCsv(db, collectionId),
    orderLines: orderLinesCsv(db, collectionId),
    serviceRecords: serviceRecordsCsv(db, collectionId),
  };
  const folderName = folderNames();
  const planned: { path: string; link: LinkView; belongsTo: 'item' | 'order'; name: string; id: string }[] = [];
  const items = allPages((offset) => listItemSummaries(db, collectionId, { limit: PAGE, offset }));
  for (const s of items) {
    const name = s.displayName ?? s.productName ?? T('common.unnamedItem');
    const links = listAttachments(db, collectionId, 'item', s.id);
    if (!links.length) continue;
    const folder = folderName(name, s.id);
    const counts = new Map<string, number>();
    for (const l of links) {
      const shelf = itemShelf(l);
      const n = counts.get(shelf) ?? 0;
      counts.set(shelf, n + 1);
      planned.push({ path: `${shelf}/${folder}/${fileName(l, n)}`, link: l, belongsTo: 'item', name, id: s.id });
    }
  }
  const sellers = sellerNames(db, collectionId);
  for (const o of allOrders(db, collectionId)) {
    const links = listAttachments(db, collectionId, 'order', o.id);
    if (!links.length) continue;
    const label =
      [o.orderedOn, o.retailerId ? sellers.get(o.retailerId) : null, o.orderNumber && `#${o.orderNumber}`]
        .filter(Boolean)
        .join(' ') || 'order';
    const folder = folderName(label, o.id);
    for (const [i, l] of links.entries())
      planned.push({
        path: `receipts/orders/${folder}/${fileName(l, i)}`,
        link: l,
        belongsTo: 'order',
        name: label,
        id: o.id,
      });
  }

  const zip = new ZipWriter(write, opts.zip64Always);
  const text = (s: string) => new TextEncoder().encode(s);
  const index: CsvCell[][] = [];
  let missing = 0;
  await zip.add('items.csv', text(csvs.items), true);
  await zip.add('orders.csv', text(csvs.orders), true);
  await zip.add('order-lines.csv', text(csvs.orderLines), true);
  await zip.add('service-records.csv', text(csvs.serviceRecords), true);
  for (const { path, link: l, belongsTo, name, id } of planned) {
    const bytes = await files.read(l.attachment.sha256);
    if (bytes) await zip.add(path, bytes, !l.attachment.mimeType.startsWith('image/'));
    else missing++;
    index.push([path, bytes ? null : 'missing', l.tag, belongsTo, name, id, l.attachment.originalFilename, l.caption]);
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
    T('server.everythingReadme.serviceRecords'),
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
