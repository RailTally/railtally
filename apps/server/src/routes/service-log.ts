// Service log over HTTP (service log SV2/SV3; data-model §5). Thin: check access, call core,
// return JSON. Writes need the full `write` scope: Claude's draft-only tokens can't record
// services (decided 2026-12-21: no draft state for a service record).
//
//   GET    /api/collections/:collectionId/service                    -> { today, jobs, due } (jobs with counts; due = overdue and soon)
//   GET    /api/collections/:collectionId/service/due?jobId=&all=1   -> { today, due }
//   POST   /api/collections/:collectionId/service/jobs               { name, intervalMonths, category, tagId?, startsOn?, notes? } (201)
//   POST   /api/collections/:collectionId/service/jobs/starter       -> { jobs } the ones added
//   PATCH  /api/collections/:collectionId/service/jobs/:jobId        { version, ...fields }
//   DELETE /api/collections/:collectionId/service/jobs/:jobId
//   PUT    /api/collections/:collectionId/service/jobs/:jobId/skips/:itemId   { skipped }
//   POST   /api/collections/:collectionId/service/records            { itemIds, jobId?, label? | jobs: [{ jobId, itemIds }], doneOn?, performedBy?, note?, cost? } (201) -> { records }
//   PATCH  /api/collections/:collectionId/service/records/:recordId   { version, ...fields }
//   DELETE /api/collections/:collectionId/service/records/:recordId
//   GET    /api/collections/:collectionId/items/:itemId/service       -> { today, jobs, records }

import {
  addServiceRecords,
  addServiceRecordsForJobs,
  addStarterServiceJobs,
  createServiceJob,
  deleteServiceJob,
  itemService,
  listServiceJobs,
  removeServiceRecord,
  serviceDueWithItems,
  serviceToday,
  setServiceJobSkip,
  updateServiceJob,
  updateServiceRecord,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import { say } from '../say.ts';

const BASE = '/api/collections/:collectionId/service';

export function serviceLogRoutes(getDb: () => Db | null) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const body = async (c: Context<CollectionEnv>) => (await c.req.json().catch(() => null)) as unknown;

  routes.get(BASE, read, (c) => {
    const db = c.get('db');
    const collectionId = c.get('collection').id;
    const today = serviceToday(db, collectionId);
    return c.json({
      today,
      jobs: listServiceJobs(db, collectionId, today),
      due: serviceDueWithItems(db, collectionId, { today, attentionOnly: true }),
    });
  });
  routes.get(`${BASE}/due`, read, (c) => {
    const db = c.get('db');
    const collectionId = c.get('collection').id;
    const today = serviceToday(db, collectionId);
    const jobId = c.req.query('jobId');
    return c.json({
      today,
      due: serviceDueWithItems(db, collectionId, { today, attentionOnly: c.req.query('all') !== '1', jobId }),
    });
  });

  routes.post(`${BASE}/jobs/starter`, write, (c) => c.json({ jobs: addStarterServiceJobs(c.get('db'), ctx(c)) }, 201));
  routes.post(`${BASE}/jobs`, write, async (c) => c.json(createServiceJob(c.get('db'), ctx(c), await body(c)), 201));
  routes.patch(`${BASE}/jobs/:jobId`, write, async (c) =>
    c.json(updateServiceJob(c.get('db'), ctx(c), c.req.param('jobId'), await body(c))),
  );
  routes.delete(`${BASE}/jobs/:jobId`, write, (c) => {
    deleteServiceJob(c.get('db'), ctx(c), c.req.param('jobId'));
    return c.body(null, 204);
  });
  routes.put(`${BASE}/jobs/:jobId/skips/:itemId`, write, async (c) => {
    const input = (await body(c)) as { skipped?: unknown } | null;
    // Only a real true or false changes the reminders; anything else is a mistake, not a skip.
    if (typeof input?.skipped !== 'boolean') {
      return c.json({ error: 'validation_failed', ...say('server.serviceLog.skipNeedsBoolean') }, 400);
    }
    setServiceJobSkip(c.get('db'), ctx(c), c.req.param('jobId'), c.req.param('itemId'), input.skipped);
    return c.body(null, 204);
  });

  routes.post(`${BASE}/records`, write, async (c) => {
    const { itemIds, jobs, ...rest } = ((await body(c)) ?? {}) as { itemIds?: unknown; jobs?: unknown } & Record<
      string,
      unknown
    >;
    // `jobs` records several jobs at once (all or nothing), with one bill over all of them.
    if (jobs !== undefined) {
      return c.json({ records: addServiceRecordsForJobs(c.get('db'), ctx(c), jobs, rest) }, 201);
    }
    const ids = Array.isArray(itemIds) && itemIds.every((i) => typeof i === 'string') ? (itemIds as string[]) : [];
    return c.json({ records: addServiceRecords(c.get('db'), ctx(c), ids, rest) }, 201);
  });
  routes.patch(`${BASE}/records/:recordId`, write, async (c) =>
    c.json(updateServiceRecord(c.get('db'), ctx(c), c.req.param('recordId'), await body(c))),
  );
  routes.delete(`${BASE}/records/:recordId`, write, (c) => {
    removeServiceRecord(c.get('db'), ctx(c), c.req.param('recordId'));
    return c.body(null, 204);
  });

  routes.get('/api/collections/:collectionId/items/:itemId/service', read, (c) =>
    c.json(itemService(c.get('db'), c.get('collection').id, c.req.param('itemId'))),
  );

  return routes;
}
