// CSV exports (roadmap 1.30). Each list screen's "Export CSV" calls one of these with the
// same filters it shows. Readable by any member (viewers included) and read-scope tokens.
//
//   GET /api/collections/:collectionId/export/items.csv            ?status=&category=&locationId=&tagId=&seriesId=&forSale=true&q=
//   GET /api/collections/:collectionId/export/reference/:kind.csv
//   GET /api/collections/:collectionId/export/orders.csv
//   GET /api/collections/:collectionId/export/sale-sheet.(pdf|txt)   ?category=&locationId=&tagId=&seriesId=&ownerMemberId=&q=
//                                                                      &title=&contact=&paper=letter|a4
//   GET /api/collections/:collectionId/export/insurance-summary         same query; counts + totals (JSON)
//   GET /api/collections/:collectionId/export/insurance.(pdf|csv|zip)  ?values=replacement|actual_cash|both
//                                                                      &preordered=1&category=&locationId=

import {
  CoreError,
  getItem,
  getSettings,
  hasEquipmentDetails,
  insuranceReport,
  isReferenceKind,
  itemCost,
  listItemSummaries,
  listItems,
  listOrders,
  listReference,
  saleSheet,
  saleSheetText,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { toCsv } from '@railtally/importers';
import { CATEGORIES, conditionLabel, ITEM_STATUSES, type ItemStatus } from '@railtally/shared';
import { type Context, Hono } from 'hono';
import { type CollectionEnv, requireCollection } from '../access.ts';
import type { FileStore } from '../files/store.ts';
import { insuranceCsv, insurancePdf, insuranceZip, pretty } from '../insurance-export.ts';
import { saleSheetPdf } from '../sale-sheet-export.ts';
import { say } from '../say.ts';

const BASE = '/api/collections/:collectionId/export';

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

const today = () => new Date().toISOString().slice(0, 10);
const money = (minor: number | null | undefined, currency: string | null | undefined) => {
  if (minor == null || !currency) return null;
  const digits =
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  return (minor / 10 ** digits).toFixed(digits);
};

function send(c: Context<CollectionEnv>, name: string, csv: string) {
  return c.body(csv, 200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="railtally-${name}-${today()}.csv"`,
    'cache-control': 'no-store',
  });
}

export function exportRoutes(getDb: () => Db | null, getFiles: () => FileStore | null = () => null) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');

  routes.get(`${BASE}/items.csv`, read, (c) => {
    const db = c.get('db');
    const collectionId = c.get('collection').id;
    const category = c.req.query('category');
    const opts = {
      status: (c.req.query('status') ?? '')
        .split(',')
        .filter((s): s is ItemStatus => (ITEM_STATUSES as readonly string[]).includes(s)),
      category: (CATEGORIES as readonly string[]).includes(category ?? '')
        ? (category as (typeof CATEGORIES)[number])
        : undefined,
      locationId: c.req.query('locationId'),
      tagId: c.req.query('tagId'),
      seriesId: c.req.query('seriesId'),
      forSale: c.req.query('forSale') === 'true' ? true : undefined,
      q: c.req.query('q'),
    };
    const scale = getSettings(db, collectionId)['display.condition_scale'];
    const full = new Map(
      allPages((offset) => listItems(db, collectionId, { ...opts, limit: PAGE, offset })).map((i) => [i.id, i]),
    );
    // Car details, so the export can be filled in and re-imported with "Update existing items".
    const refNames = (kind: 'car_type' | 'coupler_type') =>
      new Map(listReference(db, collectionId, kind, { includeHidden: true }).map((r) => [r.id, r.name]));
    const carTypes = refNames('car_type');
    const couplers = refNames('coupler_type');
    const rows = allPages((offset) => listItemSummaries(db, collectionId, { ...opts, limit: PAGE, offset })).map(
      (s) => {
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
      },
    );
    // Headers stay English on purpose: the import screen recognises them when this file is
    // re-imported (packages/shared/src/import-fields.ts), whatever language the screen is in.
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
    return send(c, 'items', toCsv(header, rows));
  });

  routes.get(`${BASE}/reference/:file`, read, (c) => {
    const kind = c.req.param('file').replace(/\.csv$/, '');
    if (!isReferenceKind(kind)) return c.json({ error: 'not_found' }, 404);
    const rows = listReference(c.get('db'), c.get('collection').id, kind, { includeHidden: true }).map((r) => [
      r.name,
      r.aliases.join('; '),
      (r as { reportingMark?: string | null }).reportingMark ?? null,
      r.hidden,
      r.notes,
      r.id,
    ]);
    return send(
      c,
      kind.replace(/_/g, '-'),
      toCsv(['Name', 'Other names', 'Reporting mark', 'Hidden', 'Notes', 'RailTally ID'], rows),
    );
  });

  routes.get(`${BASE}/orders.csv`, read, (c) => {
    const db = c.get('db');
    const collectionId = c.get('collection').id;
    const sellers = new Map(
      listReference(db, collectionId, 'retailer', { includeHidden: true }).map((r) => [r.id, r.name]),
    );
    const rows = allPages((offset) => listOrders(db, collectionId, { limit: PAGE, offset })).map((o) => [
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
    return send(c, 'orders', toCsv(header, rows));
  });

  // What the insurance export screen shows before downloading: counts and totals only.
  routes.get(`${BASE}/insurance-summary`, read, (c) => {
    try {
      const r = insuranceReport(c.get('db'), c.get('collection').id, {
        values: c.req.query('values') ?? 'replacement',
        includePreordered: c.req.query('preordered') === '1',
        ...(c.req.query('category') ? { category: c.req.query('category') } : {}),
        ...(c.req.query('locationId') ? { locationId: c.req.query('locationId') } : {}),
      });
      return c.json({
        currency: r.currency,
        kinds: r.kinds,
        totals: r.totals,
        byCategory: r.byCategory,
        photos: r.rows.reduce((a, row) => a + row.photos.length, 0),
        receipts:
          r.rows.reduce((a, row) => a + row.receipts.length, 0) + r.orders.reduce((a, o) => a + o.files.length, 0),
      });
    } catch (err) {
      if (err instanceof CoreError) return c.json({ error: err.code, message: err.message }, 400);
      throw err;
    }
  });

  // Insurance package (2.10): PDF, CSV, or a ZIP with both plus photos and receipts.
  for (const format of ['pdf', 'csv', 'zip'] as const)
    routes.get(`${BASE}/insurance.${format}`, read, async (c) => {
      const db = c.get('db');
      const files = getFiles();
      if (!files) return c.json({ error: 'starting', ...say('server.exports.fileStorageAvailable') }, 503);
      const collectionId = c.get('collection').id;
      let report: ReturnType<typeof insuranceReport>;
      try {
        report = insuranceReport(db, collectionId, {
          values: c.req.query('values') ?? 'replacement',
          includePreordered: c.req.query('preordered') === '1',
          ...(c.req.query('category') ? { category: c.req.query('category') } : {}),
          ...(c.req.query('locationId') ? { locationId: c.req.query('locationId') } : {}),
        });
      } catch (err) {
        if (err instanceof CoreError) return c.json({ error: err.code, message: err.message }, 400);
        throw err;
      }
      const ctx = {
        report,
        files,
        conditionScale: getSettings(db, collectionId)['display.condition_scale'],
        ownerName: (c.get('user') as { displayName?: string | null } | undefined)?.displayName ?? null,
      };
      const name = `railtally-insurance-${today()}`;
      const headers = (type: string, ext: string) => ({
        'content-type': type,
        'content-disposition': `attachment; filename="${name}.${ext}"`,
        'cache-control': 'no-store',
      });
      if (format === 'csv') return c.body(insuranceCsv(ctx), 200, headers('text/csv; charset=utf-8', 'csv'));
      if (format === 'pdf')
        return c.body(new Uint8Array(await insurancePdf(ctx)), 200, headers('application/pdf', 'pdf'));
      return c.body(await insuranceZip(ctx), 200, headers('application/zip', 'zip'));
    });

  // Sale sheet (FS2): the For sale tab's items with its filters, as a PDF or as text to paste.
  // The title and contact line come with each request and are never stored.
  for (const format of ['pdf', 'txt'] as const)
    routes.get(`${BASE}/sale-sheet.${format}`, read, async (c) => {
      const db = c.get('db');
      const collectionId = c.get('collection').id;
      const q = (k: string) => c.req.query(k) || undefined;
      let sheet: ReturnType<typeof saleSheet>;
      try {
        sheet = saleSheet(db, collectionId, {
          category: q('category'),
          locationId: q('locationId'),
          tagId: q('tagId'),
          seriesId: q('seriesId'),
          ownerMemberId: q('ownerMemberId'),
          q: q('q'),
        });
      } catch (err) {
        if (err instanceof CoreError) return c.json({ error: err.code, message: err.message }, 400);
        throw err;
      }
      const title = (c.req.query('title') ?? '').slice(0, 120) || null;
      const contact = (c.req.query('contact') ?? '').slice(0, 200) || null;
      const scale = getSettings(db, collectionId)['display.condition_scale'];
      const disposition = (ext: string) => `attachment; filename="railtally-for-sale-${today()}.${ext}"`;
      if (format === 'txt') {
        const text = saleSheetText(sheet, { scale, title, contact, money: pretty });
        return c.body(text, 200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      }
      const files = getFiles();
      if (!files) return c.json({ error: 'starting', ...say('server.exports.fileStorageAvailable') }, 503);
      const pdf = await saleSheetPdf({
        sheet,
        files,
        conditionScale: scale,
        title,
        contact,
        paper: c.req.query('paper') === 'a4' ? 'a4' : 'letter',
      });
      return c.body(new Uint8Array(pdf), 200, {
        'content-type': 'application/pdf',
        'content-disposition': disposition('pdf'),
        'cache-control': 'no-store',
      });
    });

  return routes;
}
