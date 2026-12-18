// CSV exports (roadmap 1.30). Each list screen's "Export CSV" calls one of these with the
// same filters it shows. Readable by any member (viewers included) and read-scope tokens.
//
//   GET /api/collections/:collectionId/export/items.csv            ?status=&category=&locationId=&tagId=&seriesId=&forSale=true&ownerMemberId=&q=
//   GET /api/collections/:collectionId/export/reference/:kind.csv
//   GET /api/collections/:collectionId/export/orders.csv
//   GET /api/collections/:collectionId/export/everything.zip           CSVs + photos + receipts (collection-export.ts)
//   GET /api/collections/:collectionId/export/sale-sheet.(pdf|txt)   ?category=&locationId=&tagId=&seriesId=&ownerMemberId=&q=
//                                                                      &title=&contact=&paper=letter|a4
//   GET /api/collections/:collectionId/export/insurance-summary         same query; counts + totals (JSON)
//   GET /api/collections/:collectionId/export/insurance.(pdf|csv|zip)  ?values=replacement|actual_cash|both
//                                                                      &preordered=1&category=&locationId=&other=0

import {
  CoreError,
  getSettings,
  insuranceReport,
  isReferenceKind,
  listReference,
  saleSheet,
  saleSheetText,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { toCsv } from '@railtally/importers';
import { CATEGORIES, ITEM_STATUSES, type ItemStatus } from '@railtally/shared';
import { type Context, Hono } from 'hono';
import { type CollectionEnv, requireCollection } from '../access.ts';
import { itemsCsv, ordersCsv, writeEverythingZip } from '../collection-export.ts';
import type { FileStore } from '../files/store.ts';
import { insuranceCsv, insurancePdf, insuranceZip, pretty } from '../insurance-export.ts';
import { saleSheetPdf } from '../sale-sheet-export.ts';
import { say } from '../say.ts';

const BASE = '/api/collections/:collectionId/export';

const today = () => new Date().toISOString().slice(0, 10);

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
      ownerMemberId: c.req.query('ownerMemberId'),
      q: c.req.query('q'),
    };
    return send(c, 'items', itemsCsv(db, collectionId, opts));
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

  routes.get(`${BASE}/orders.csv`, read, (c) => send(c, 'orders', ordersCsv(c.get('db'), c.get('collection').id)));

  // Export everything (decided 2026-12-15): items, orders and order lines as CSV, plus every
  // photo, receipt and other file on items and orders, streamed as one ZIP.
  routes.get(`${BASE}/everything.zip`, read, (c) => {
    const files = getFiles();
    if (!files) return c.json({ error: 'starting', ...say('server.exports.fileStorageAvailable') }, 503);
    const db = c.get('db');
    const collectionId = c.get('collection').id;
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    void endStream(
      writeEverythingZip(db, collectionId, files, (bytes) => writer.write(bytes), { today: today() }),
      writer,
    );
    return c.body(readable, 200, {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="railtally-everything-${today()}.zip"`,
      'cache-control': 'no-store',
    });
  });

  // What the insurance export screen shows before downloading: counts and totals only.
  routes.get(`${BASE}/insurance-summary`, read, (c) => {
    try {
      const r = insuranceReport(c.get('db'), c.get('collection').id, {
        values: c.req.query('values') ?? 'replacement',
        includePreordered: c.req.query('preordered') === '1',
        ...(c.req.query('category') ? { category: c.req.query('category') } : {}),
        ...(c.req.query('locationId') ? { locationId: c.req.query('locationId') } : {}),
        otherCosts: c.req.query('other') !== '0',
      });
      return c.json({
        currency: r.currency,
        kinds: r.kinds,
        totals: r.totals,
        byCategory: r.byCategory,
        otherCosts: {
          included: r.otherCosts.included,
          count: r.otherCosts.rows.length,
          totalMinor: r.otherCosts.totalMinor,
          leftOut: r.otherCosts.leftOut,
        },
        grandTotalMinor: r.grandTotalMinor,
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
          otherCosts: c.req.query('other') !== '0',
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

/**
 * Ends a streamed download when its work does. A failure part-way cuts the download off, so the
 * browser shows it as failed rather than saving a damaged zip as if it were whole. A download the
 * browser cancelled (even just as the work finished) makes close and abort fail too: that is
 * ignored, since nobody is left to tell, and an unhandled rejection would stop the server.
 */
export async function endStream(
  work: Promise<unknown>,
  writer: WritableStreamDefaultWriter<Uint8Array>,
): Promise<void> {
  try {
    await work;
  } catch (err) {
    await writer.abort(err).catch(() => undefined);
    return;
  }
  await writer.close().catch(() => undefined);
}
