// The home dashboard and the Reports page over HTTP (roadmap 2.11–2.12). Read-only; any
// member (viewers included) and read-scope tokens.
//
//   GET /api/collections/:collectionId/dashboard            -> value by category, preorders, activity
//   GET /api/collections/:collectionId/reports/duplicates   -> groups of items lettered the same
//   GET /api/collections/:collectionId/reports/weights      -> NMRA RP-20.1 underweight cars
//   GET /api/collections/:collectionId/reports/wheelsets    -> wheelset planner
//   GET /api/collections/:collectionId/reports/spending     -> spent per year (orders, item prices, work), sales
//   GET /api/collections/:collectionId/show-snapshot        -> the offline copy for a train show (3.2)

import {
  dashboard,
  duplicateRoadNumbers,
  showSnapshot,
  spendingReport,
  underweightCars,
  wheelsetPlanner,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { Hono } from 'hono';
import { type CollectionEnv, requireCollection } from '../access.ts';

const BASE = '/api/collections/:collectionId';

export function reportRoutes(getDb: () => Db | null) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  routes.get(`${BASE}/dashboard`, read, (c) => c.json(dashboard(c.get('db'), c.get('collection').id)));
  routes.get(`${BASE}/reports/duplicates`, read, (c) =>
    c.json({ groups: duplicateRoadNumbers(c.get('db'), c.get('collection').id) }),
  );
  routes.get(`${BASE}/reports/weights`, read, (c) => c.json(underweightCars(c.get('db'), c.get('collection').id)));
  routes.get(`${BASE}/reports/wheelsets`, read, (c) => c.json(wheelsetPlanner(c.get('db'), c.get('collection').id)));
  routes.get(`${BASE}/reports/spending`, read, (c) => c.json(spendingReport(c.get('db'), c.get('collection').id)));
  routes.get(`${BASE}/show-snapshot`, read, (c) => c.json(showSnapshot(c.get('db'), c.get('collection').id)));
  return routes;
}
