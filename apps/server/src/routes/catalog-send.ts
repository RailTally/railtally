// Sending one product to the community catalog, from its item page (docs/community-catalog.md
// §6.2, D4 S4). The rules are in core (`catalog-send.ts`, `catalog-link.ts`); this file asks the
// catalog and passes its answers in.
//
//   GET  /api/collections/:cid/products/:pid/catalog          -> card (state, can it go, lookup, offers)
//   GET  /api/collections/:cid/products/:pid/catalog/preview  -> { items, withheld } (what would go)
//   POST /api/collections/:cid/products/:pid/catalog/check    -> card, after asking the catalog
//   POST /api/collections/:cid/products/:pid/catalog/send     { sendId, sourceNote?, displayName?, agreeCc0? }
//   POST /api/collections/:cid/products/:pid/catalog/link     { catalogId }   (Link to the catalog's copy)
//   POST /api/collections/:cid/products/:pid/catalog/dismiss
//   POST /api/collections/:cid/products/:pid/catalog/show-again
//   POST /api/collections/:cid/products/:pid/catalog/offers   { field, choice: apply | keep }
//
// Rules (maintainer, 2026-12-11): sending is an install switch (`catalog.submit`, needs
// `catalog.lookup`); any editor may send, with a browser sign-in only (never an API token or MCP);
// nothing is checked in the background, only when someone opens the card and asks. The install's
// submit key never leaves the server except to the catalog, and is never logged.

import {
  answerCatalogOffer,
  buildCatalogSubmission,
  CatalogProductInput,
  catalogCard,
  catalogLookupQuery,
  dismissCatalogSend,
  getInstallSetting,
  getProduct,
  linkToLookupMatch,
  markSentToCatalog,
  recordLookupForVersion,
  recordSubmissionStatus,
  SubmissionStatusInput,
  setInstallSetting,
  showDismissedAgain,
  waitingSubmissions,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import { type CatalogClient, CatalogError, KeyRefusedError } from '../catalog-client.ts';
import { say } from '../say.ts';

const BASE = '/api/collections/:collectionId/products/:productId/catalog';
const SEND_ID = /^[A-Za-z0-9_-]{8,80}$/;
/** The catalog's limit on ids per status request (§7.1). */
const STATUS_BATCH = 100;

export function catalogSendRoutes(getDb: () => Db | null, getClient: () => CatalogClient) {
  const routes = new Hono<CollectionEnv>();
  // One key per install: two first sends at once share one request for it, so neither's
  // submissions end up under a key that was then replaced (Codex review of ed9de69).
  let keyRequest: Promise<{ key: string; displayName: string }> | null = null;
  const firstKey = (db: Db, name: string) => {
    keyRequest ??= (async () => {
      try {
        const saved = getInstallSetting(db, 'catalog.submitter');
        if (saved) return saved;
        const key = await getClient().newKey(name);
        return setInstallSetting(db, 'catalog.submitter', { key, displayName: name }) ?? { key, displayName: name };
      } finally {
        keyRequest = null;
      }
    })();
    return keyRequest;
  };
  const read = requireCollection(getDb, 'read');
  const write = requireCollection(getDb, 'write');

  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const productId = (c: Context<CollectionEnv>) => {
    const id = c.req.param('productId') ?? '';
    // Throws not_found for another collection's product or a bad id.
    getProduct(c.get('db'), c.get('collection').id, id);
    return id;
  };
  const lookupOn = (c: Context<CollectionEnv>) => getInstallSetting(c.get('db'), 'catalog.lookup');
  const submitOn = (c: Context<CollectionEnv>) => lookupOn(c) && getInstallSetting(c.get('db'), 'catalog.submit');
  const lookupOff = (c: Context<CollectionEnv>) =>
    c.json({ error: 'catalog_off', ...say('server.catalog.turnedOff') }, 409);
  const failed = (c: Context<CollectionEnv>, err: unknown) => {
    if (err instanceof KeyRefusedError)
      return c.json({ error: 'key_refused', ...say('server.catalogSend.keyRefused') }, 409);
    if (err instanceof CatalogError) return c.json({ error: 'catalog_failed', message: err.message }, 502);
    throw err;
  };
  const card = (c: Context<CollectionEnv>, id: string) => {
    const submitter = getInstallSetting(c.get('db'), 'catalog.submitter');
    return {
      ...catalogCard(c.get('db'), c.get('collection').id, id),
      lookupOn: lookupOn(c),
      submitOn: submitOn(c),
      // Only the name: the key stays on the server.
      submitterName: submitter?.displayName ?? null,
    };
  };

  routes.get(BASE, read, (c) => c.json(card(c, productId(c))));

  routes.get(`${BASE}/preview`, read, (c) => {
    const id = productId(c);
    const built = buildCatalogSubmission(c.get('db'), c.get('collection').id, { productIds: [id] });
    return c.json({ items: built.batch.items, refs: built.refs, withheld: built.withheld });
  });

  routes.post(`${BASE}/check`, write, async (c) => {
    if (!lookupOn(c)) return lookupOff(c);
    const id = productId(c);
    const db = c.get('db');
    const collectionId = c.get('collection').id;
    try {
      // Answers for what was sent (this product and new pieces sent with it).
      const waiting = waitingSubmissions(db, collectionId, id);
      const key = getInstallSetting(db, 'catalog.submitter')?.key;
      if (key && waiting.length > 0) {
        // The catalog takes at most 100 ids a request; a big pack's pieces go in several.
        const answers: unknown[] = [];
        for (let i = 0; i < waiting.length; i += STATUS_BATCH) {
          answers.push(
            ...(await getClient().status(
              key,
              waiting.slice(i, i + STATUS_BATCH).map((w) => w.submissionId),
            )),
          );
        }
        for (const answer of answers) {
          // An answer RailTally can't read is left for the next check.
          const parsed = SubmissionStatusInput.safeParse(answer);
          if (!parsed.success) continue;
          if (parsed.data.published && !CatalogProductInput.safeParse(parsed.data.published).success) continue;
          const w = waiting.find((x) => x.submissionId === parsed.data.id);
          if (w) recordSubmissionStatus(db, ctx(c), w.productId, parsed.data);
        }
      }
      // Does the catalog have it already? Asked only for a product of the collection's own
      // that isn't waiting for review or already in.
      const now = catalogCard(db, collectionId, id);
      if (now.source === 'local' && ['none', 'rejected', 'dismissed'].includes(now.state)) {
        const query = catalogLookupQuery(db, collectionId, id);
        if (query) {
          const askedAt = getProduct(db, collectionId, id).version;
          const [answer] = await getClient().lookup([query]);
          // Kept only if nobody changed the product while the catalog answered.
          if (answer) recordLookupForVersion(db, collectionId, id, askedAt, query, { ...answer });
        }
      }
      return c.json(card(c, id));
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${BASE}/send`, write, async (c) => {
    if (c.get('apiToken')) return c.json({ error: 'forbidden', ...say('server.catalogSend.browserOnly') }, 403);
    if (!submitOn(c)) return c.json({ error: 'catalog_off', ...say('server.catalogSend.turnedOff') }, 409);
    const id = productId(c);
    const input = (await c.req.json().catch(() => null)) as {
      sendId?: unknown;
      sourceNote?: unknown;
      displayName?: unknown;
      agreeCc0?: unknown;
    } | null;
    if (typeof input?.sendId !== 'string' || !SEND_ID.test(input.sendId))
      return c.json({ error: 'validation_failed', ...say('server.catalogSend.badSendId') }, 400);
    const sourceNote = typeof input.sourceNote === 'string' && input.sourceNote.trim() ? input.sourceNote : null;
    const db = c.get('db');
    // Built (and checked) before anything is asked of the catalog.
    const built = buildCatalogSubmission(db, c.get('collection').id, { productIds: [id], sourceNote });
    try {
      let submitter = getInstallSetting(db, 'catalog.submitter');
      if (!submitter) {
        const name = typeof input.displayName === 'string' ? input.displayName.trim() : '';
        if (!name || name.length > 60 || input.agreeCc0 !== true)
          return c.json({ error: 'needs_name', ...say('server.catalogSend.needsName') }, 400);
        submitter = await firstKey(db, name);
      }
      if (!submitter) throw new Error('unreachable');
      const answer = await getClient().submit(submitter.key, { sendId: input.sendId, items: built.batch.items });
      if (!answer.ok) {
        // The catalog's own words (English): nothing is marked as sent.
        return c.json({ error: 'refused', ...say('server.catalogSend.refused'), problems: answer.problems }, 422);
      }
      markSentToCatalog(db, ctx(c), built, Object.fromEntries(answer.items.map((x) => [x.ref, x.id])));
      return c.json(card(c, id));
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${BASE}/link`, write, async (c) => {
    if (!lookupOn(c)) return lookupOff(c);
    const id = productId(c);
    const input = (await c.req.json().catch(() => null)) as { catalogId?: unknown; version?: unknown } | null;
    if (typeof input?.catalogId !== 'string' || input.catalogId.length > 60 || typeof input.version !== 'number')
      return c.json({ error: 'validation_failed', fields: { catalogId: ['required'], version: ['required'] } }, 400);
    try {
      const found = await getClient().get(input.catalogId);
      if (!found) return c.json({ error: 'not_found', ...say('server.catalog.notFound') }, 404);
      linkToLookupMatch(c.get('db'), ctx(c), id, input.version, input.catalogId, found);
      return c.json(card(c, id));
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${BASE}/dismiss`, write, (c) => {
    const id = productId(c);
    dismissCatalogSend(c.get('db'), ctx(c), id);
    return c.json(card(c, id));
  });

  routes.post(`${BASE}/show-again`, write, (c) => {
    const id = productId(c);
    showDismissedAgain(c.get('db'), ctx(c), [id]);
    return c.json(card(c, id));
  });

  routes.post(`${BASE}/offers`, write, async (c) => {
    const id = productId(c);
    const input = (await c.req.json().catch(() => null)) as { field?: unknown; choice?: unknown } | null;
    if (typeof input?.field !== 'string' || (input.choice !== 'apply' && input.choice !== 'keep'))
      return c.json({ error: 'validation_failed', fields: { field: ['required'], choice: ['apply or keep'] } }, 400);
    answerCatalogOffer(c.get('db'), ctx(c), id, input.field, input.choice);
    return c.json(card(c, id));
  });

  return routes;
}
