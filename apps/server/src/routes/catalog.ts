// Community catalog lookups (docs/community-catalog.md §7.3). Off until an administrator turns
// on Community catalog (install setting `catalog.lookup`).
//
//   GET  /api/collections/:collectionId/catalog/search?catalog=|barcode=|q=
//        -> { items: [catalog product + names in this collection + localProductId] }
//   POST /api/collections/:collectionId/catalog/use  { id, category? }  -> { product }  (copied, or the copy it has)
//   (`category` on both: only that category, for an item's Edit page; refused before copying)
//   GET  /api/collections/:collectionId/catalog/barcode-guess?code=
//        -> { guess: maker (and scale, product number) suggested by the code's prefix, or null }

import {
  type CatalogProduct,
  CatalogProductInput,
  collectionPrefixRules,
  findCommunityProduct,
  getInstallSetting,
  guessForCollection,
  listReference,
  type ReferenceKind,
  useCatalogProduct,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { CATEGORIES } from '@railtally/shared';
import { type Context, Hono } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import { barcodePrefixRules } from '../barcode-prefixes.ts';
import { type CatalogClient, CatalogError } from '../catalog-client.ts';
import { say } from '../say.ts';

const BASE = '/api/collections/:collectionId';

export function catalogRoutes(getDb: () => Db | null, getClient: () => CatalogClient) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  const write = requireCollection(getDb, 'write');

  const off = (c: Context<CollectionEnv>) =>
    getInstallSetting(c.get('db'), 'catalog.lookup')
      ? null
      : c.json({ error: 'catalog_off', ...say('server.catalog.turnedOff') }, 409);
  const failed = (c: Context<CollectionEnv>, err: unknown) => {
    if (err instanceof CatalogError) return c.json({ error: 'catalog_failed', ...say(err.key, err.params) }, 502);
    throw err;
  };

  routes.get(`${BASE}/catalog/search`, read, async (c) => {
    const stop = off(c);
    if (stop) return stop;
    const input = {
      catalog: c.req.query('catalog')?.slice(0, 80),
      barcode: c.req.query('barcode')?.slice(0, 40),
      q: c.req.query('q')?.slice(0, 200),
    };
    // Only this category (an item's Edit page: its category can't change).
    const category = c.req.query('category');
    if (category !== undefined && !(CATEGORIES as readonly string[]).includes(category)) {
      return c.json({ error: 'validation_failed', fields: { category: ['unknown category'] } }, 400);
    }
    if (!input.catalog?.trim() && !input.barcode?.trim() && !(input.q && input.q.trim().length >= 2)) {
      return c.json({ error: 'validation_failed', ...say('server.catalog.typeSomething') }, 400);
    }
    // A barcode with letters (a Code 128/39 scan) or no digits matches no barcode: the catalog
    // keys barcodes on their digits, so asking would match an unrelated one or every product
    // (Codex review of c1da3fc).
    const barcode = input.barcode?.trim();
    if (barcode && (/\p{L}/u.test(barcode) || !/\d/.test(barcode))) return c.json({ items: [] });
    try {
      // The catalog filters by category before its limit; an older catalog ignores it, so the
      // answers are filtered here too (Codex review of 96327cd).
      const found = (await getClient().search({ ...input, ...(category ? { category } : {}) })).filter(
        (p) => !category || p.category === category,
      );
      const db = c.get('db');
      const collectionId = c.get('collection').id;
      // Names as this collection calls them, for showing the results.
      const lists = new Map<ReferenceKind, Map<string, string>>();
      const name = (kind: ReferenceKind, key: string | null) => {
        if (!key) return null;
        let map = lists.get(kind);
        if (!map) {
          map = new Map(
            listReference(db, collectionId, kind, { includeHidden: true })
              .filter((r) => r.globalKey)
              .map((r) => [r.globalKey as string, r.name]),
          );
          lists.set(kind, map);
        }
        return map.get(key) ?? null;
      };
      return c.json({
        items: found.map((p: CatalogProduct) => ({
          ...p,
          manufacturerName: name('manufacturer', p.manufacturerKey),
          scaleName: name('scale', p.scaleKey),
          roadName: name('road_name', p.roadNameKey),
          localProductId: findCommunityProduct(db, collectionId, p.id),
        })),
      });
    } catch (err) {
      return failed(c, err);
    }
  });

  // A scan nobody knows (the maintainer, 2026-12-16): the maker its company prefix names, from the
  // catalog's prefix rules (kept a week, docs/community-catalog.md §7.3). Only the rules are fetched;
  // the code itself never leaves the install. A suggestion only: nothing is saved.
  routes.get(`${BASE}/catalog/barcode-guess`, read, async (c) => {
    const stop = off(c);
    if (stop) return stop;
    const code = (c.req.query('code') ?? '').slice(0, 40);
    if (!code.trim()) return c.json({ error: 'validation_failed', fields: { code: ['required'] } }, 400);
    const db = c.get('db');
    const rules = collectionPrefixRules(db, c.get('collection').id, await barcodePrefixRules(db, getClient()));
    const guess = guessForCollection(code, rules);
    return c.json({
      guess: guess && {
        prefix: guess.prefix,
        manufacturerId: guess.manufacturerId,
        manufacturerName: guess.manufacturerName,
        scaleId: guess.scaleId,
        scaleName: guess.scaleName,
        productNumber: guess.productNumber,
      },
    });
  });

  routes.post(`${BASE}/catalog/use`, write, async (c) => {
    const stop = off(c);
    if (stop) return stop;
    const input = (await c.req.json().catch(() => null)) as { id?: unknown; category?: unknown } | null;
    if (typeof input?.id !== 'string' || input.id.length > 60) {
      return c.json({ error: 'validation_failed', fields: { id: ['required'] } }, 400);
    }
    if (input.category !== undefined && !(CATEGORIES as readonly string[]).includes(String(input.category))) {
      return c.json({ error: 'validation_failed', fields: { category: ['unknown category'] } }, 400);
    }
    try {
      const found = await getClient().get(input.id);
      if (!found) return c.json({ error: 'not_found', ...say('server.catalog.notFound') }, 404);
      // Refused before fetching pieces when the catalog's own differs (Codex review of 80d9398);
      // core checks the product it would actually return (a copy may have been recategorised).
      if (
        input.category !== undefined &&
        found.category !== input.category &&
        !findCommunityProduct(c.get('db'), c.get('collection').id, found.id)
      ) {
        return c.json({ error: 'validation_failed', ...say('server.catalog.otherCategory') }, 400);
      }
      // A set or pack brings what it holds: fetch those catalog products too (T7), unless this
      // one was copied before (then its copy is used as it is).
      const pieces: unknown[] = [];
      if (!findCommunityProduct(c.get('db'), c.get('collection').id, found.id)) {
        // The catalog sends them with the pack; an older catalog doesn't, so those are asked for.
        const sent = (found as { pieces?: unknown }).pieces;
        // Only readable ones count; anything else is asked for on its own (review of e01f8c0).
        if (Array.isArray(sent))
          for (const p of sent.slice(0, 200)) if (CatalogProductInput.safeParse(p).success) pieces.push(p);
        const have = new Set(pieces.map((p) => (p as { id?: unknown }).id));
        const ids = [
          ...new Set((found.contents ?? []).map((x) => x.productId).filter((x): x is string => !!x && !have.has(x))),
        ];
        // All of them (the catalog sends at most 200), eight at a time (Codex review of 0629626).
        for (let i = 0; i < ids.length; i += 8) {
          const got = await Promise.all(ids.slice(i, i + 8).map((id) => getClient().get(id)));
          for (const piece of got) if (piece) pieces.push(piece);
        }
      }
      const product = useCatalogProduct(
        c.get('db'),
        { collectionId: c.get('collection').id, actor: actorFor(c.var) },
        found,
        pieces,
        input.category !== undefined ? { category: String(input.category) } : {},
      );
      return c.json({ product });
    } catch (err) {
      return failed(c, err);
    }
  });

  return routes;
}
