// The home dashboard and the Reports page over HTTP (roadmap 2.11–2.12). Read-only; any
// member (viewers included) and read-scope tokens.
//
//   GET /api/collections/:collectionId/dashboard            -> value by category, preorders, activity
//   GET /api/collections/:collectionId/reports/duplicates   -> groups of items lettered the same
//   GET /api/collections/:collectionId/reports/weights      -> NMRA RP-20.1 underweight cars
//   GET /api/collections/:collectionId/reports/wheelsets    -> wheelset planner
//   GET /api/collections/:collectionId/reports/spending     -> spent per year (orders, item prices, work), sales
//   GET /api/collections/:collectionId/reports/spending/:year -> what is behind one year ('none' = date not known, 'all')
//   GET /api/collections/:collectionId/show-snapshot        -> the offline copy for a train show (3.2)

import {
  dashboard,
  duplicateRoadNumbers,
  showSnapshot,
  spendingDetail,
  spendingReport,
  underweightCars,
  wheelsetPlanner,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { Hono } from 'hono';
import { type CollectionEnv, requireCollection } from '../access.ts';
import { barcodePrefixRules } from '../barcode-prefixes.ts';
import type { CatalogClient } from '../catalog-client.ts';

const BASE = '/api/collections/:collectionId';

export function reportRoutes(getDb: () => Db | null, getClient?: () => CatalogClient) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  routes.get(`${BASE}/dashboard`, read, (c) => c.json(dashboard(c.get('db'), c.get('collection').id)));
  routes.get(`${BASE}/reports/duplicates`, read, (c) =>
    c.json({ groups: duplicateRoadNumbers(c.get('db'), c.get('collection').id) }),
  );
  routes.get(`${BASE}/reports/weights`, read, (c) => c.json(underweightCars(c.get('db'), c.get('collection').id)));
  routes.get(`${BASE}/reports/wheelsets`, read, (c) => c.json(wheelsetPlanner(c.get('db'), c.get('collection').id)));
  routes.get(`${BASE}/reports/spending`, read, (c) => c.json(spendingReport(c.get('db'), c.get('collection').id)));
  routes.get(`${BASE}/reports/spending/:year`, read, (c) => {
    const y = c.req.param('year');
    const which = y === 'all' ? 'all' : y === 'none' ? null : /^\d{4}$/.test(y) ? Number(y) : undefined;
    if (which === undefined) return c.notFound();
    return c.json(spendingDetail(c.get('db'), c.get('collection').id, which));
  });
  // With the catalog's barcode prefix rules while lookups are on, so a scan at a show can still
  // suggest a maker offline (fetched only if the install's copy is over a week old).
  routes.get(`${BASE}/show-snapshot`, read, async (c) => {
    const db = c.get('db');
    const client = getClient?.();
    const rules = client ? await barcodePrefixRules(db, client) : [];
    return c.json(showSnapshot(db, c.get('collection').id, rules));
  });
  return routes;
}
