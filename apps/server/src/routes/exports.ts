// CSV exports (roadmap 1.30). Each list screen's "Export CSV" calls one of these with the
// same filters it shows. Readable by any member (viewers included) and read-scope tokens.
//
//   GET /api/collections/:collectionId/export/items.csv            ?status=&category=&locationId=&tagId=&q=
//   GET /api/collections/:collectionId/export/reference/:kind.csv
//   GET /api/collections/:collectionId/export/orders.csv

import {
  getSettings,
  isReferenceKind,
  itemCost,
  listItemSummaries,
  listItems,
  listOrders,
  listReference,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { toCsv } from '@railtally/importers';
import { CATEGORIES, conditionLabel, ITEM_STATUSES, type ItemStatus } from '@railtally/shared';
import { type Context, Hono } from 'hono';
import { type CollectionEnv, requireCollection } from '../access.ts';

const BASE = '/api/collections/:collectionId/export';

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

export function exportRoutes(getDb: () => Db | null) {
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
      q: c.req.query('q'),
      limit: 1000,
    };
    const scale = getSettings(db, collectionId)['display.condition_scale'];
    const full = new Map(listItems(db, collectionId, opts).map((i) => [i.id, i]));
    const rows = listItemSummaries(db, collectionId, opts).map((s) => {
      const i = full.get(s.id);
      const cost = itemCost(db, collectionId, s.id);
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
    const rows = listOrders(db, collectionId, { limit: 1000 }).map((o) => [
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

  return routes;
}
