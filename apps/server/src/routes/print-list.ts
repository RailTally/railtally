// Printed lists (PL1): the items list as it is on screen, as a PDF.
//
//   POST /api/collections/:collectionId/export/print-list.pdf   JSON body: core PrintListOptions
//        (layout pocket|table, order road|maker|screen, prices, photos, the list's filters,
//         ids for the screen's order, columns for the table, title, paper letter|a4)
//
//   GET  /api/collections/:collectionId/export/series-checklists.pdf   ?seriesId= (one series; else
//        every series not hidden). Paper from the collection's units. (PL2)
//
// POST rather than GET because "as sorted on screen" sends every item id in its order. It only
// reads, so viewers and read-scope tokens may use it, as with the other exports.

import { CoreError, printList, seriesChecklists } from '@railtally/core';
import type { Db } from '@railtally/db';
import { Hono } from 'hono';
import { type CollectionEnv, requireCollection } from '../access.ts';
import type { FileStore } from '../files/store.ts';
import { printListPdf, seriesChecklistPdf } from '../print-list-export.ts';

const today = () => new Date().toISOString().slice(0, 10);

export function printListRoutes(getDb: () => Db | null, getFiles: () => FileStore | null = () => null) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');

  routes.post('/api/collections/:collectionId/export/print-list.pdf', read, async (c) => {
    const input = await c.req.json().catch(() => null);
    let list: ReturnType<typeof printList>;
    try {
      list = printList(c.get('db'), c.get('collection').id, input ?? {});
    } catch (err) {
      if (err instanceof CoreError) return c.json({ error: err.code, message: err.message }, 400);
      throw err;
    }
    const pdf = await printListPdf({ list, files: getFiles() });
    return c.body(new Uint8Array(pdf), 200, {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="railtally-list-${today()}.pdf"`,
      'cache-control': 'no-store',
    });
  });

  routes.get('/api/collections/:collectionId/export/series-checklists.pdf', read, async (c) => {
    let lists: ReturnType<typeof seriesChecklists>;
    try {
      lists = seriesChecklists(c.get('db'), c.get('collection').id, c.req.query('seriesId') || null);
    } catch (err) {
      if (err instanceof CoreError)
        return c.json({ error: err.code, message: err.message }, err.code === 'not_found' ? 404 : 400);
      throw err;
    }
    const pdf = await seriesChecklistPdf(lists);
    return c.body(new Uint8Array(pdf), 200, {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="railtally-series-${today()}.pdf"`,
      'cache-control': 'no-store',
    });
  });

  return routes;
}
