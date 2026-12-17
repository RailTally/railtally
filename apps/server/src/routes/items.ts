// Items over HTTP (roadmap 1.5).
//
//   GET    /api/collections/:collectionId/items            ?q=&status=owned,wishlist&category=&productId=&locationId=&tagId=&seriesId=&forSale=true&limit=&offset=
//   POST   /api/collections/:collectionId/items            -> item (201). `write:draft` tokens create drafts only.
//   GET    /api/collections/:collectionId/items/:id
//   PATCH  /api/collections/:collectionId/items/:id        { version, ...fields }
//   DELETE /api/collections/:collectionId/items/:id
//   POST   /api/collections/:collectionId/items/:id/restore
//   POST   /api/collections/:collectionId/items/:id/status { to, version, effectiveOn?, reason?, cascade? }
//   GET    /api/collections/:collectionId/items/:id/events
//   GET    /api/collections/:collectionId/items/:id/purchase -> the item's order line (price paid), or null
//   POST   /api/collections/:collectionId/items/:id/preorder-order -> a preorder's first order (price + deposit)
//   PUT    /api/collections/:collectionId/items/:id/price    { amountMinor, currency } | null
//   GET    /api/collections/:collectionId/items/:id/cost     -> { currency, totalMinor | null, estimated, parts, unknownBecause }
//   GET    /api/collections/:collectionId/items/:id/sale        -> the item's sale (cash in hand, gain), or null
//   GET    /api/collections/:collectionId/items/:id/valuations  -> { valuations } newest first
//   POST   /api/collections/:collectionId/items/:id/valuations  { kind, amountMinor, asOfOn, source?, sourceUrl?, note? } (201)
//   PATCH  /api/collections/:collectionId/valuations/:id         { version, ...fields }
//   DELETE /api/collections/:collectionId/valuations/:id
//   POST   /api/collections/:collectionId/items/receive     { itemIds, receivedOn, locationId?, payBalance? } -> preorders arrived
//   POST   /api/collections/:collectionId/items/packs       { ...pack fields, children? } -> { pack, children } (201)
//   GET    /api/collections/:collectionId/items/:id/pack    -> { pack, children }
//   PUT    /api/collections/:collectionId/items/:id/cost-weights  [{ itemId, costWeight }]
//   POST   /api/collections/:collectionId/items/:id/confirm-box-barcode -> { item, warnings } (the scanned box barcode goes on the product)
//   POST   /api/collections/:collectionId/items/sets        { productId | product, contents?, costWeights?, item } -> set (201)
//   GET    /api/collections/:collectionId/items/:id/set     -> { pack, children, pieces, track, trackAdded }
//   POST   /api/collections/:collectionId/items/:id/set/add     { contents, updateSaved? } -> set
//   POST   /api/collections/:collectionId/items/:id/set/remove  { itemId | trackProductId, updateSaved? } -> set
//   GET    /api/collections/:collectionId/items/:id/modifications
//   POST   /api/collections/:collectionId/items/:id/modifications { kind, changes?, cost?, … } -> modification (201)
//   POST   /api/collections/:collectionId/modifications   { itemIds, kind, changes?, cost?, costSplit? } -> { modifications } (201)
//   PATCH  /api/collections/:collectionId/modifications/:id  { version, description?, performed?, cost?, … }
//   DELETE /api/collections/:collectionId/modifications/:id  (undoes its changes)

import {
  acceptEtaSuggestion,
  addModification,
  addPreorderHistory,
  addToSet,
  addValuation,
  changeItemStatus,
  confirmBoxBarcode,
  createItem,
  createItemOwner,
  createPack,
  createSet,
  deleteItem,
  deleteItemOwner,
  deleteValuation,
  dismissEtaSuggestion,
  getItem,
  getItemMounts,
  getItemPurchase,
  getItemSale,
  getPack,
  getSet,
  hasMoreItems,
  itemCost,
  itemHistory,
  listItemEvents,
  listItemOwners,
  listItemSummaries,
  listItems,
  listItemsForBulk,
  listModifications,
  listValuations,
  loadsGoingAlong,
  mountCandidates,
  previewItemLineRemoval,
  receiveItems,
  removeFromSet,
  removeModification,
  restoreItem,
  setCostWeights,
  setItemPrice,
  startPreorderOrder,
  trashItemOffOrder,
  undoableStatusChange,
  undoStatusChange,
  updateItem,
  updateItemOwner,
  updateModification,
  updateValuation,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { CATEGORIES, ITEM_STATUSES, type ItemStatus } from '@railtally/shared';
import { type Context, Hono } from 'hono';
import { actorFor, type CollectionEnv, draftOnly, requireCollection } from '../access.ts';
import { say } from '../say.ts';

const BASE = '/api/collections/:collectionId/items';
const MODS = '/api/collections/:collectionId/modifications';

export function itemRoutes(getDb: () => Db | null) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  const draft = requireCollection(getDb, 'write:draft');
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const opts = (c: Context<CollectionEnv>) => ({ draftOnly: draftOnly(c.var) });
  const body = async (c: Context<CollectionEnv>) => (await c.req.json().catch(() => null)) as unknown;
  const num = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : undefined);

  routes.get(BASE, read, (c) => {
    const category = c.req.query('category');
    const status = (c.req.query('status') ?? '')
      .split(',')
      .filter((s): s is ItemStatus => (ITEM_STATUSES as readonly string[]).includes(s));
    // ?view=summary adds product, maker, road and location names for list screens;
    // ?view=bulk adds what the bulk edit table edits (car details, location, version).
    const view = c.req.query('view');
    const list = view === 'bulk' ? listItemsForBulk : view === 'summary' ? listItemSummaries : listItems;
    const opts = {
      status,
      category: (CATEGORIES as readonly string[]).includes(category ?? '')
        ? (category as (typeof CATEGORIES)[number])
        : undefined,
      productId: c.req.query('productId'),
      locationId: c.req.query('locationId'),
      tagId: c.req.query('tagId'),
      seriesId: c.req.query('seriesId'),
      ownerMemberId: c.req.query('ownerMemberId'),
      forSale: c.req.query('forSale') === 'true' ? true : undefined,
      q: c.req.query('q'),
      limit: num(c.req.query('limit')),
      offset: num(c.req.query('offset')),
    };
    const items = list(c.get('db'), c.get('collection').id, opts);
    return c.json({ items, more: hasMoreItems(c.get('db'), c.get('collection').id, opts) });
  });

  // Item owners (club members who own items, decided 2026-11-28).
  const OWNERS = '/api/collections/:collectionId/owners';
  routes.get(OWNERS, read, (c) => c.json({ owners: listItemOwners(c.get('db'), c.get('collection').id) }));
  routes.post(OWNERS, write, async (c) => c.json(createItemOwner(c.get('db'), ctx(c), await body(c)), 201));
  routes.patch(`${OWNERS}/:ownerId`, write, async (c) =>
    c.json(updateItemOwner(c.get('db'), ctx(c), c.req.param('ownerId'), await body(c))),
  );
  routes.delete(`${OWNERS}/:ownerId`, write, (c) =>
    c.json(deleteItemOwner(c.get('db'), ctx(c), c.req.param('ownerId'))),
  );

  routes.get(`${BASE}/:id/sale`, read, (c) =>
    c.json({ sale: getItemSale(c.get('db'), c.get('collection').id, c.req.param('id')) }),
  );
  routes.get(`${BASE}/:id/valuations`, read, (c) =>
    c.json({ valuations: listValuations(c.get('db'), c.get('collection').id, c.req.param('id')) }),
  );
  routes.post(`${BASE}/:id/valuations`, write, async (c) =>
    c.json(addValuation(c.get('db'), ctx(c), c.req.param('id'), await body(c)), 201),
  );
  routes.patch('/api/collections/:collectionId/valuations/:valuationId', write, async (c) =>
    c.json(updateValuation(c.get('db'), ctx(c), c.req.param('valuationId'), await body(c))),
  );
  routes.delete('/api/collections/:collectionId/valuations/:valuationId', write, (c) => {
    deleteValuation(c.get('db'), ctx(c), c.req.param('valuationId'));
    return c.body(null, 204);
  });
  routes.post(`${BASE}/receive`, write, async (c) => c.json(receiveItems(c.get('db'), ctx(c), await body(c))));
  routes.post(`${BASE}/packs`, draft, async (c) =>
    c.json(createPack(c.get('db'), ctx(c), await body(c), opts(c)), 201),
  );
  routes.post(`${BASE}/:id/confirm-box-barcode`, write, (c) =>
    c.json(confirmBoxBarcode(c.get('db'), ctx(c), c.req.param('id'))),
  );
  // Claude's suggested preorder dates: accepting or dismissing is for a person in the app.
  const person = (c: Context<CollectionEnv>) =>
    c.get('apiToken')
      ? c.json({ error: 'forbidden', ...say('server.items.handleSuggestionsRailtallyApp') }, 403)
      : null;
  routes.get(`${BASE}/:id/eta`, read, (c) => {
    const id = c.req.param('id');
    // Page through every preorder, not just the first 1000 (Codex review #37).
    let row: ReturnType<typeof listItemSummaries>[number] | undefined;
    for (let offset = 0; !row; offset += 1000) {
      const page = listItemSummaries(c.get('db'), c.get('collection').id, {
        status: ['preordered'],
        limit: 1000,
        offset,
      });
      row = page.find((s) => s.id === id);
      if (page.length < 1000) break;
    }
    return c.json({ timing: row?.etaTiming ?? null, suggestion: row?.etaSuggestion ?? null });
  });
  routes.post(
    `${BASE}/eta-suggestions/:sid/accept`,
    write,
    (c) => person(c) ?? c.json(acceptEtaSuggestion(c.get('db'), ctx(c), c.req.param('sid'))),
  );
  routes.post(`${BASE}/eta-suggestions/:sid/dismiss`, write, (c) => {
    const no = person(c);
    if (no) return no;
    dismissEtaSuggestion(c.get('db'), ctx(c), c.req.param('sid'));
    return c.body(null, 204);
  });
  routes.post(`${BASE}/sets`, write, async (c) => c.json(createSet(c.get('db'), ctx(c), await body(c), opts(c)), 201));
  routes.post(`${BASE}/:id/set/add`, write, async (c) =>
    c.json(addToSet(c.get('db'), ctx(c), c.req.param('id'), await body(c), opts(c))),
  );
  routes.post(`${BASE}/:id/set/remove`, write, async (c) =>
    c.json(removeFromSet(c.get('db'), ctx(c), c.req.param('id'), await body(c), opts(c))),
  );
  // Loads riding on cars (§13 2026-12-11). Linking and unlinking is PATCH mountedOnItemId.
  // Loads a sale of these owned items marks sold with them (they ride on them). Reads only.
  // POST with the ids in the body: a sale of 500 items would overflow a query string.
  routes.post(`${BASE}/loads-going-along`, read, async (c) => {
    const b: unknown = await c.req.json().catch(() => null);
    const raw = b && typeof b === 'object' ? (b as { itemIds?: unknown }).itemIds : undefined;
    if (!Array.isArray(raw)) {
      return c.json(
        { error: 'validation_failed', ...say('server.items.sendItemIds'), fields: { itemIds: ['required'] } },
        400,
      );
    }
    const ids = raw.filter((x): x is string => typeof x === 'string').slice(0, 2000);
    const loads = loadsGoingAlong(c.get('db'), c.get('collection').id, ids, 'owned');
    return c.json({ loads: loads.map((l) => ({ id: l.id, displayName: l.displayName, roadNumber: l.roadNumber })) });
  });
  routes.get(`${BASE}/:id/mounts`, read, (c) =>
    c.json(getItemMounts(c.get('db'), c.get('collection').id, c.req.param('id'))),
  );
  routes.get(`${BASE}/:id/mount-candidates`, read, (c) =>
    c.json({
      items: mountCandidates(
        c.get('db'),
        c.get('collection').id,
        c.req.param('id'),
        c.req.query('side') === 'cars' ? 'cars' : 'loads',
      ),
    }),
  );
  routes.get(`${BASE}/:id/set`, read, (c) => c.json(getSet(c.get('db'), c.get('collection').id, c.req.param('id'))));
  routes.get(`${BASE}/:id/pack`, read, (c) => c.json(getPack(c.get('db'), c.get('collection').id, c.req.param('id'))));
  routes.put(`${BASE}/:id/cost-weights`, write, async (c) =>
    c.json(setCostWeights(c.get('db'), ctx(c), c.req.param('id'), await body(c))),
  );
  routes.post(BASE, draft, async (c) => c.json(createItem(c.get('db'), ctx(c), await body(c), opts(c)), 201));
  routes.get(`${BASE}/:id`, read, (c) => c.json(getItem(c.get('db'), c.get('collection').id, c.req.param('id'))));
  routes.patch(`${BASE}/:id`, draft, async (c) =>
    c.json(updateItem(c.get('db'), ctx(c), c.req.param('id'), await body(c), opts(c))),
  );
  routes.delete(`${BASE}/:id`, draft, (c) => {
    deleteItem(c.get('db'), ctx(c), c.req.param('id'), opts(c));
    return c.body(null, 204);
  });
  // Trash an item but keep its order: its line comes off, the order and its other lines stay
  // (2026-12-11). The preview is what the delete dialog shows (new total, overpaid).
  routes.get(`${BASE}/:id/order-line-removal`, read, (c) =>
    c.json({ removal: previewItemLineRemoval(c.get('db'), c.get('collection').id, c.req.param('id')) }),
  );
  routes.post(`${BASE}/:id/trash-off-order`, write, async (c) =>
    c.json(trashItemOffOrder(c.get('db'), ctx(c), c.req.param('id'), await body(c))),
  );
  routes.post(`${BASE}/:id/restore`, write, (c) => c.json(restoreItem(c.get('db'), ctx(c), c.req.param('id'))));
  routes.post(`${BASE}/:id/status`, write, async (c) =>
    c.json(changeItemStatus(c.get('db'), ctx(c), c.req.param('id'), await body(c))),
  );
  routes.post(`${BASE}/:id/status/undo`, write, async (c) =>
    c.json(undoStatusChange(c.get('db'), ctx(c), c.req.param('id'), await body(c))),
  );
  routes.get(`${BASE}/:id/purchase`, read, (c) =>
    c.json({ purchase: getItemPurchase(c.get('db'), c.get('collection').id, c.req.param('id')) }),
  );
  routes.put(`${BASE}/:id/price`, write, async (c) =>
    c.json({ purchase: setItemPrice(c.get('db'), ctx(c), c.req.param('id'), await body(c)) }),
  );
  routes.post(`${BASE}/:id/preorder-order`, write, async (c) =>
    c.json(startPreorderOrder(c.get('db'), ctx(c), c.req.param('id'), await body(c)), 201),
  );
  // A bought item's preorder, added afterwards (2026-12-17): links its line to the preorder order.
  routes.post(`${BASE}/:id/preorder-history`, write, async (c) =>
    c.json(addPreorderHistory(c.get('db'), ctx(c), c.req.param('id'), await body(c))),
  );
  routes.get(`${BASE}/:id/cost`, read, (c) => c.json(itemCost(c.get('db'), c.get('collection').id, c.req.param('id'))));
  routes.get(`${BASE}/:id/events`, read, (c) =>
    c.json({ events: listItemEvents(c.get('db'), c.get('collection').id, c.req.param('id')) }),
  );
  // Readable change history: who changed what and when (item page).
  routes.get(`${BASE}/:id/history`, read, (c) => {
    const db = c.get('db');
    const cid = c.get('collection').id;
    const id = c.req.param('id');
    getItem(db, cid, id); // 404 for an item from another collection
    const undo = undoableStatusChange(db, cid, id);
    return c.json({
      entries: itemHistory(db, cid, id),
      // The status change Undo would reverse, and the status it puts the item back to.
      undo: undo ? { eventId: undo.id, to: undo.fromStatus } : null,
    });
  });

  routes.get(`${BASE}/:id/modifications`, read, (c) =>
    c.json({ modifications: listModifications(c.get('db'), c.get('collection').id, c.req.param('id')) }),
  );
  routes.post(`${BASE}/:id/modifications`, write, async (c) => {
    const [created] = addModification(c.get('db'), ctx(c), [c.req.param('id')], await body(c));
    return c.json(created, 201);
  });
  routes.post(MODS, write, async (c) => {
    const input = (await body(c)) as Record<string, unknown> | null;
    const { itemIds, ...rest } = input ?? {};
    const ids = Array.isArray(itemIds) ? itemIds.filter((x): x is string => typeof x === 'string') : [];
    return c.json({ modifications: addModification(c.get('db'), ctx(c), ids, rest) }, 201);
  });
  routes.patch(`${MODS}/:id`, write, async (c) =>
    c.json(updateModification(c.get('db'), ctx(c), c.req.param('id'), await body(c))),
  );
  routes.delete(`${MODS}/:id`, write, (c) => {
    removeModification(c.get('db'), ctx(c), c.req.param('id'));
    return c.body(null, 204);
  });

  return routes;
}
