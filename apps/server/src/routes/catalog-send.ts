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
  answerSeriesOffer,
  applySeriesUpdate,
  buildCatalogSubmission,
  buildCorrection,
  buildSeriesCorrection,
  CatalogProductInput,
  CatalogSeriesInput,
  catalogCandidates,
  catalogCard,
  catalogLookupQuery,
  catalogPhotoCard,
  catalogPhotoToSend,
  catalogSeriesHere,
  copyCatalogSeries,
  dismissCatalogSend,
  dismissCorrection,
  dismissSeriesCorrection,
  followReplacement,
  forgetCatalogSubmissions,
  forgetSeriesSubmissions,
  getInstallSetting,
  getProduct,
  linkSeriesToCatalog,
  linkToLookupMatch,
  markSentToCatalog,
  markSeriesCorrectionSent,
  markSeriesSent,
  recordLookupForVersion,
  recordPhotoSent,
  recordPhotoStatus,
  recordSeriesStatus,
  recordSubmissionStatus,
  SeriesStatusInput,
  SubmissionStatusInput,
  seriesCatalogCard,
  seriesCorrections,
  seriesSendPreview,
  seriesWaitingCars,
  setInstallSetting,
  showDismissedAgain,
  showDismissedCorrections,
  waitingPhotoSends,
  waitingSubmissions,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import type { AuthEnv } from '../auth/routes.ts';
import {
  type CatalogClient,
  CatalogError,
  KeyRefusedError,
  NameRefusedError,
  type SendProblemAnswer,
} from '../catalog-client.ts';
import type { FileStore } from '../files/store.ts';
import { say } from '../say.ts';

/** What a send request may carry for the install's first key (the person's name and choices). */
type SendInput = {
  sendId?: unknown;
  sourceNote?: unknown;
  displayName?: unknown;
  agreeCc0?: unknown;
  /** Credit the name on the catalog's public pages (§6.8). */
  credit?: unknown;
  /** The person ticked that they understand the name is public. */
  agreePublic?: unknown;
};

const BASE = '/api/collections/:collectionId/products/:productId/catalog';
const BULK = '/api/collections/:collectionId/catalog/products';
/** At most this many products a request (the catalog's lookup and submission limits). */
const BULK_BATCH = 100;
const SEND_ID = /^[A-Za-z0-9_-]{8,80}$/;
/** The catalog's limit on ids per status request (§7.1). */
const STATUS_BATCH = 100;

export function catalogSendRoutes(
  getDb: () => Db | null,
  getClient: () => CatalogClient,
  opts: { demo?: boolean; files?: () => FileStore | null } = {},
) {
  const routes = new Hono<CollectionEnv>();
  // One key per install: two first sends at once share one request for it, so neither's
  // submissions end up under a key that was then replaced (Codex review of ed9de69). The key is
  // made with the first request's choices; submitterFor then brings it in line with the choices
  // of any other request that carries them.
  type Submitter = { key: string; displayName: string; firstSend?: true };
  let keyRequest: Promise<Submitter & { madeWith: string }> | null = null;
  const choiceId = (name: string, credit: boolean) => `${credit ? 'public' : 'private'}:${name}`;
  const firstKey = (db: Db, name: string, credit: boolean) => {
    // A saved key is handed back without touching keyRequest (an async body that returns at once
    // would clear it before it was set, and a forgotten key would stay cached).
    const saved = getInstallSetting(db, 'catalog.submitter');
    if (saved && !keyRequest) return Promise.resolve({ ...saved, madeWith: '' });
    keyRequest ??= (async () => {
      try {
        const key = await getClient().newKey(name, { credit, agreePublic: credit });
        const made = setInstallSetting(db, 'catalog.submitter', {
          key,
          displayName: name,
          firstSend: true as const,
        }) ?? {
          key,
          displayName: name,
          firstSend: true as const,
        };
        return { ...made, madeWith: choiceId(name, credit) };
      } finally {
        keyRequest = null;
      }
    })();
    return keyRequest;
  };
  /** Something was sent with the key: its choices can no longer be changed by a send request. */
  const keyUsed = (db: Db) => {
    const s = getInstallSetting(db, 'catalog.submitter');
    if (s?.firstSend) setInstallSetting(db, 'catalog.submitter', { key: s.key, displayName: s.displayName });
  };
  /**
   * The install's submit key; the first send makes it from the name and choices in the request
   * (docs/community-catalog.md §6.2, §6.8). A request that doesn't say whether to credit the name
   * is anonymous: a name is never published unless the person said so and ticked that they
   * understand it. The catalog may refuse the name (taken, reserved…): the answer says why.
   * A request that carries the choices while the key was made by a first send that hasn't gone
   * through yet (it failed and was tried again, or two ran at once) applies them to the key, so
   * what the person chose last is what the catalog shows. Once something was sent, choices in a
   * request change nothing: only Settings → Admin does (Codex and Antigravity reviews of c4f98be).
   */
  const submitterFor = async (
    c: Context<CollectionEnv>,
    db: Db,
    input: SendInput,
  ): Promise<{ key: string; displayName: string } | Response> => {
    const saved = getInstallSetting(db, 'catalog.submitter');
    const carriesChoices = typeof input.displayName === 'string' || typeof input.credit === 'boolean';
    if (saved && (!carriesChoices || !saved.firstSend)) return saved;
    const name = typeof input.displayName === 'string' ? input.displayName.trim() : '';
    const credit = input.credit === true;
    if (!name || name.length > 60 || input.agreeCc0 !== true || (credit && input.agreePublic !== true))
      return c.json({ error: 'needs_name', ...say('server.catalogSend.needsName') }, 400);
    try {
      const have = await firstKey(db, name, credit);
      if (have.madeWith === choiceId(name, credit) || !have.firstSend) return have;
      // Asked again now: another request may have sent in the meantime, and a used key stays as it is.
      if (!getInstallSetting(db, 'catalog.submitter')?.firstSend)
        return getInstallSetting(db, 'catalog.submitter') ?? have;
      const done = await getClient().changeCredit(have.key, { displayName: name, credit, agreePublic: credit });
      // Marked as unsent again only if nothing was sent while the catalog answered.
      const still = getInstallSetting(db, 'catalog.submitter')?.firstSend === true;
      return (
        setInstallSetting(db, 'catalog.submitter', {
          key: have.key,
          displayName: done.displayName,
          ...(still ? { firstSend: true as const } : {}),
        }) ?? have
      );
    } catch (err) {
      if (err instanceof NameRefusedError)
        return c.json({ error: 'name_refused', code: err.code, ...say('server.catalogSend.nameRefused') }, 400);
      throw err;
    }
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
  // A demo install never sends, whatever its switch says: the cards offer no Send button.
  const submitOn = (c: Context<CollectionEnv>) =>
    !opts.demo && lookupOn(c) && getInstallSetting(c.get('db'), 'catalog.submit');
  const lookupOff = (c: Context<CollectionEnv>) =>
    c.json({ error: 'catalog_off', ...say('server.catalog.turnedOff') }, 409);
  const failed = (c: Context<CollectionEnv>, err: unknown) => {
    if (err instanceof KeyRefusedError)
      return c.json(
        err.reason === 'blocked'
          ? {
              error: 'key_blocked',
              reference: err.reference,
              ...say('server.catalogSend.keyBlocked', { reference: err.reference ?? '—' }),
            }
          : { error: 'key_refused', ...say('server.catalogSend.keyRefused') },
        409,
      );
    if (err instanceof CatalogError) return c.json({ error: 'catalog_failed', ...say(err.key, err.params) }, 502);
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
    return c.json({ items: built.batch.items, refs: built.refs, withheld: built.withheld, roadMarks: built.roadMarks });
  });

  // --- Photos of your own items (docs/community-catalog.md §6.9) ----------------------------------
  //
  //   GET  .../catalog/photos        -> { catalogId, photos, submitOn, submitterName }
  //   POST .../catalog/photos/check  -> the same, after asking the catalog about waiting photos
  //   POST .../catalog/photos/send   { sendId, attachmentId, photoConsent, displayName?, agreeCc0?, credit?, agreePublic? }
  //
  // Never sent by default and never in bulk: one photo per request, with the person's tick that
  // they took it and agree it is public domain. The bytes are RailTally's own cleaned copy.

  const photoCard = (c: Context<CollectionEnv>, id: string) => ({
    ...catalogPhotoCard(c.get('db'), c.get('collection').id, id),
    submitOn: Boolean(submitOn(c)),
    submitterName: getInstallSetting(c.get('db'), 'catalog.submitter')?.displayName ?? null,
  });

  routes.get(`${BASE}/photos`, read, (c) => c.json(photoCard(c, productId(c))));

  routes.post(`${BASE}/photos/check`, write, async (c) => {
    if (!lookupOn(c)) return lookupOff(c);
    const db = c.get('db');
    const id = productId(c);
    const key = getInstallSetting(db, 'catalog.submitter')?.key;
    try {
      if (key) {
        for (const w of waitingPhotoSends(db, c.get('collection').id, id)) {
          const answer = await getClient().photoStatus(key, w.catalogPhotoId);
          recordPhotoStatus(db, ctx(c), w.id, answer);
        }
      }
      return c.json(photoCard(c, id));
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${BASE}/photos/send`, write, async (c) => {
    const input = (await c.req.json().catch(() => null)) as
      | (SendInput & { attachmentId?: unknown; photoConsent?: unknown })
      | null;
    const stop = mayNotSend(c, input);
    if (stop || !input) return stop ?? c.json({ error: 'validation_failed' }, 400);
    if (input.photoConsent !== true)
      return c.json({ error: 'needs_consent', ...say('server.catalogPhotos.needsConsent') }, 400);
    const id = productId(c);
    const db = c.get('db');
    const attachmentId = typeof input.attachmentId === 'string' ? input.attachmentId : '';
    const target = catalogPhotoToSend(db, c.get('collection').id, id, attachmentId);
    const bytes = await opts.files?.()?.read(target.sha256);
    if (!bytes) return c.json({ error: 'file_missing', ...say('server.catalogPhotos.fileGone') }, 409);
    try {
      const submitter = await submitterFor(c, db, input);
      if (submitter instanceof Response) return submitter;
      const answer = await getClient().sendPhoto(submitter.key, target.catalogId, {
        sendId: input.sendId as string,
        bytes,
      });
      if (!answer.ok)
        return c.json(
          { error: 'photo_refused', code: answer.code, ...say('server.catalogPhotos.refused', { code: answer.code }) },
          422,
        );
      keyUsed(db);
      recordPhotoSent(db, ctx(c), id, attachmentId, {
        sendId: input.sendId as string,
        catalogPhotoId: answer.id,
        status: answer.status,
      });
      return c.json(photoCard(c, id));
    } catch (err) {
      return failed(c, err);
    }
  });

  /** Asks for the answers to these waiting submissions, 100 ids a request, and takes them in. */
  const refreshStatuses = async (c: Context<CollectionEnv>, waiting: { productId: string; submissionId: string }[]) => {
    const db = c.get('db');
    const key = getInstallSetting(db, 'catalog.submitter')?.key;
    if (!key || waiting.length === 0) return;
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
  };

  /**
   * Asks whether the catalog has these products (one request, at most 100), for those of the
   * collection's own that aren't waiting or in already. Answers are kept only for a product that
   * didn't change while the catalog answered.
   */
  const lookUp = async (c: Context<CollectionEnv>, ids: string[]) => {
    const db = c.get('db');
    const collectionId = c.get('collection').id;
    const asks: { id: string; version: number; query: NonNullable<ReturnType<typeof catalogLookupQuery>> }[] = [];
    for (const id of ids) {
      const now = catalogCard(db, collectionId, id);
      if (now.source !== 'local' || !['none', 'rejected', 'dismissed'].includes(now.state)) continue;
      const query = catalogLookupQuery(db, collectionId, id);
      if (query) asks.push({ id, version: getProduct(db, collectionId, id).version, query });
    }
    if (asks.length === 0) return;
    const answers = await getClient().lookup(asks.map((a) => a.query));
    asks.forEach((a, n) => {
      const answer = answers[n];
      if (answer) recordLookupForVersion(db, collectionId, a.id, a.version, a.query, { ...answer });
    });
  };

  // Whether a display name could be shown publicly (§6.8), asked while the person types it. Only
  // the typed name goes to the catalog (anonymous, no key unless the install already has one).
  routes.get('/api/collections/:collectionId/catalog/name-check', write, async (c) => {
    // Only a name for sending matters, so the same switch (and the demo's block) as sending.
    if (!submitOn(c)) return c.json({ error: 'catalog_off', ...say('server.catalogSend.turnedOff') }, 409);
    const name = (c.req.query('name') ?? '').slice(0, 200);
    try {
      return c.json(await getClient().checkName(name, getInstallSetting(c.get('db'), 'catalog.submitter')?.key));
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${BASE}/check`, write, async (c) => {
    if (!lookupOn(c)) return lookupOff(c);
    const id = productId(c);
    try {
      // Answers for what was sent (this product and new pieces sent with it), then the lookup.
      await refreshStatuses(c, waitingSubmissions(c.get('db'), c.get('collection').id, id));
      await lookUp(c, [id]);
      return c.json(card(c, id));
    } catch (err) {
      return failed(c, err);
    }
  });

  /** Checks the request may send; the reason it can't as a response, or null. */
  const mayNotSend = (c: Context<CollectionEnv>, input: SendInput | null) => {
    if (c.get('apiToken')) return c.json({ error: 'forbidden', ...say('server.catalogSend.browserOnly') }, 403);
    if (!submitOn(c)) return c.json({ error: 'catalog_off', ...say('server.catalogSend.turnedOff') }, 409);
    if (typeof input?.sendId !== 'string' || !SEND_ID.test(input.sendId))
      return c.json({ error: 'validation_failed', ...say('server.catalogSend.badSendId') }, 400);
    return null;
  };
  const noteOf = (input: SendInput) =>
    typeof input.sourceNote === 'string' && input.sourceNote.trim() ? input.sourceNote : null;

  /**
   * Sends a built batch with the install's key (made on the first send) and marks what the
   * catalog took. Returns the catalog's refusal, or null when it was taken.
   */
  const sendBatch = async (
    c: Context<CollectionEnv>,
    input: SendInput & { sendId: string },
    built: { batch: { items: unknown[] }; refs: Record<string, string>; sent: Record<string, never> | object },
  ): Promise<{ problems: SendProblemAnswer[] } | Response | null> => {
    const db = c.get('db');
    const submitter = await submitterFor(c, db, input);
    if (submitter instanceof Response) return submitter;
    const answer = await getClient().submit(submitter.key, { sendId: input.sendId, items: built.batch.items });
    // The catalog's own words (English): nothing is marked as sent.
    if (!answer.ok) return { problems: answer.problems };
    keyUsed(db);
    markSentToCatalog(
      db,
      ctx(c),
      built as Parameters<typeof markSentToCatalog>[2],
      Object.fromEntries(answer.items.map((x) => [x.ref, x.id])),
    );
    return null;
  };
  const refused = (c: Context<CollectionEnv>, problems: SendProblemAnswer[]) =>
    c.json({ error: 'refused', ...say('server.catalogSend.refused'), problems }, 422);

  routes.post(`${BASE}/send`, write, async (c) => {
    const input = (await c.req.json().catch(() => null)) as SendInput | null;
    const stop = mayNotSend(c, input);
    if (stop || !input) return stop ?? c.json({ error: 'validation_failed' }, 400);
    const id = productId(c);
    // Built (and checked) before anything is asked of the catalog.
    const built = buildCatalogSubmission(c.get('db'), c.get('collection').id, {
      productIds: [id],
      sourceNote: noteOf(input),
    });
    try {
      const result = await sendBatch(c, input as SendInput & { sendId: string }, built);
      if (result instanceof Response) return result;
      if (result) return refused(c, result.problems);
      return c.json(card(c, id));
    } catch (err) {
      return failed(c, err);
    }
  });

  // Suggest this correction (D4 S5): an `update` of the fields picked.
  routes.post(`${BASE}/correct`, write, async (c) => {
    const input = (await c.req.json().catch(() => null)) as (SendInput & { fields?: unknown }) | null;
    const stop = mayNotSend(c, input);
    if (stop || !input) return stop ?? c.json({ error: 'validation_failed' }, 400);
    const id = productId(c);
    const db = c.get('db');
    const built = buildCorrection(db, c.get('collection').id, id, { fields: input.fields, sourceNote: noteOf(input) });
    try {
      const result = await sendBatch(c, input as SendInput & { sendId: string }, built);
      if (result instanceof Response) return result;
      if (result) {
        // The catalog merged this product into another since: point the copy there and say so.
        const moved = result.problems.find((p) => p.ref === 'p1' && p.replacedBy)?.replacedBy;
        const from = built.batch.items[0]?.productId;
        if (moved && from) {
          const replacement = await getClient().get(moved);
          if (replacement) {
            followReplacement(db, ctx(c), id, from, replacement);
            return c.json({ error: 'replaced', ...say('server.catalogSend.replaced'), ...card(c, id) }, 409);
          }
        }
        return refused(c, result.problems);
      }
      return c.json(card(c, id));
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${BASE}/corrections/dismiss`, write, async (c) => {
    const id = productId(c);
    const input = (await c.req.json().catch(() => null)) as { field?: unknown } | null;
    if (typeof input?.field !== 'string')
      return c.json({ error: 'validation_failed', fields: { field: ['required'] } }, 400);
    dismissCorrection(c.get('db'), ctx(c), id, input.field);
    return c.json(card(c, id));
  });

  routes.post(`${BASE}/corrections/show-again`, write, (c) => {
    const id = productId(c);
    showDismissedCorrections(c.get('db'), ctx(c), id);
    return c.json(card(c, id));
  });

  // --- The bulk page (D4 S5) ---------------------------------------------------------------

  const list = (c: Context<CollectionEnv>) => {
    const submitter = getInstallSetting(c.get('db'), 'catalog.submitter');
    return {
      rows: catalogCandidates(c.get('db'), c.get('collection').id),
      lookupOn: lookupOn(c),
      submitOn: submitOn(c),
      submitterName: submitter?.displayName ?? null,
    };
  };
  const idsOf = (value: unknown, max: number): string[] | null =>
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= max &&
    value.every((x) => typeof x === 'string' && x.length <= 60)
      ? [...new Set(value as string[])]
      : null;
  const ownIds = (c: Context<CollectionEnv>, ids: string[]) => {
    for (const id of ids) getProduct(c.get('db'), c.get('collection').id, id); // not_found otherwise
    return ids;
  };

  routes.get(`${BULK}`, read, (c) => c.json(list(c)));

  routes.post(`${BULK}/check`, write, async (c) => {
    if (!lookupOn(c)) return lookupOff(c);
    const input = (await c.req.json().catch(() => null)) as { productIds?: unknown } | null;
    const ids = idsOf(input?.productIds, BULK_BATCH);
    if (!ids) return c.json({ error: 'validation_failed', fields: { productIds: ['1 to 100 ids'] } }, 400);
    ownIds(c, ids);
    try {
      const db = c.get('db');
      const collectionId = c.get('collection').id;
      await refreshStatuses(
        c,
        ids.flatMap((id) => waitingSubmissions(db, collectionId, id)),
      );
      await lookUp(c, ids);
      return c.json(list(c));
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${BULK}/send`, write, async (c) => {
    const input = (await c.req.json().catch(() => null)) as (SendInput & { productIds?: unknown }) | null;
    const stop = mayNotSend(c, input);
    if (stop || !input) return stop ?? c.json({ error: 'validation_failed' }, 400);
    const ids = idsOf(input.productIds, BULK_BATCH);
    if (!ids) return c.json({ error: 'validation_failed', fields: { productIds: ['1 to 100 ids'] } }, 400);
    ownIds(c, ids);
    const built = buildCatalogSubmission(c.get('db'), c.get('collection').id, {
      productIds: ids,
      sourceNote: noteOf(input),
    });
    try {
      const result = await sendBatch(c, input as SendInput & { sendId: string }, built);
      if (result instanceof Response) return result;
      if (result) return refused(c, result.problems);
      return c.json(list(c));
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${BULK}/show-dismissed`, write, async (c) => {
    const input = (await c.req.json().catch(() => null)) as { productIds?: unknown } | null;
    // No ids: every dismissed product.
    const ids = input?.productIds === undefined ? undefined : idsOf(input.productIds, BULK_BATCH);
    if (ids === null) return c.json({ error: 'validation_failed', fields: { productIds: ['1 to 100 ids'] } }, 400);
    if (ids) ownIds(c, ids);
    showDismissedAgain(c.get('db'), ctx(c), ids);
    return c.json(list(c));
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
    const input = (await c.req.json().catch(() => null)) as {
      field?: unknown;
      choice?: unknown;
      link?: { entryId?: unknown; key?: unknown };
    } | null;
    if (typeof input?.field !== 'string' || (input.choice !== 'apply' && input.choice !== 'keep'))
      return c.json({ error: 'validation_failed', fields: { field: ['required'], choice: ['apply or keep'] } }, 400);
    const l = input.link;
    const link =
      l && typeof l.entryId === 'string' && typeof l.key === 'string' ? { entryId: l.entryId, key: l.key } : undefined;
    answerCatalogOffer(c.get('db'), ctx(c), id, input.field, input.choice, link);
    return c.json(card(c, id));
  });

  // --- Series (docs/community-catalog.md §6.7, SR6b) -----------------------------------------
  //
  //   GET  /api/collections/:cid/series/:sid/catalog         -> card (state, what would go, offers)
  //   POST /api/collections/:cid/series/:sid/catalog/check   -> card, after asking for waiting answers (its cars', then its own)
  //   POST /api/collections/:cid/series/:sid/catalog/send    { sendId, sourceNote?, displayName?, agreeCc0? }
  //   POST /api/collections/:cid/series/:sid/catalog/offers  { key, choice: apply | keep }

  const SERIES = '/api/collections/:collectionId/series/:seriesId/catalog';
  const seriesCard = (c: Context<CollectionEnv>) => {
    const submitter = getInstallSetting(c.get('db'), 'catalog.submitter');
    return {
      ...seriesCatalogCard(c.get('db'), c.get('collection').id, c.req.param('seriesId') ?? ''),
      ...seriesCorrections(c.get('db'), c.get('collection').id, c.req.param('seriesId') ?? ''),
      lookupOn: lookupOn(c),
      submitOn: submitOn(c),
      submitterName: submitter?.displayName ?? null,
    };
  };

  routes.get(SERIES, read, (c) => c.json(seriesCard(c)));

  routes.post(`${SERIES}/check`, write, async (c) => {
    if (!lookupOn(c)) return lookupOff(c);
    const db = c.get('db');
    const seriesId = c.req.param('seriesId') ?? '';
    const card = seriesCatalogCard(db, c.get('collection').id, seriesId);
    const key = getInstallSetting(db, 'catalog.submitter')?.key;
    // Both answers are asked for, each on its own: one failing never keeps the other from being
    // taken in (Codex reviews of 5325494 and 39d6929). The first failure is reported afterwards.
    let failure: { err: unknown } | null = null;
    if (card.submissionId && key) {
      try {
        for (const answer of await getClient().seriesStatus(key, [card.submissionId])) {
          // An answer RailTally can't read is left for the next check.
          const parsed = SeriesStatusInput.safeParse(answer);
          if (parsed.success) recordSeriesStatus(db, ctx(c), seriesId, parsed.data);
        }
      } catch (err) {
        failure = { err };
      }
    }
    try {
      // The answers for its cars that were sent and wait for review: an approved car is linked
      // only then, and only then goes with its place.
      await refreshStatuses(c, seriesWaitingCars(db, c.get('collection').id, seriesId));
    } catch (err) {
      failure ??= { err };
    }
    if (failure) return failed(c, failure.err);
    return c.json(seriesCard(c));
  });

  routes.post(`${SERIES}/send`, write, async (c) => {
    const input = (await c.req.json().catch(() => null)) as SendInput | null;
    const stop = mayNotSend(c, input);
    if (stop || !input) return stop ?? c.json({ error: 'validation_failed' }, 400);
    const db = c.get('db');
    const seriesId = c.req.param('seriesId') ?? '';
    const preview = seriesSendPreview(db, c.get('collection').id, seriesId, noteOf(input));
    if (!preview.send)
      return c.json(
        { error: 'validation_failed', ...say('server.catalogSend.seriesCantSend'), reasons: preview.reasons },
        409,
      );
    try {
      const submitter = await submitterFor(c, db, input);
      if (submitter instanceof Response) return submitter;
      const answer = await getClient().submitSeries(submitter.key, { ...preview.send, sendId: input.sendId });
      if (!answer.ok) return refused(c, answer.problems);
      keyUsed(db);
      markSeriesSent(db, ctx(c), seriesId, preview, answer.id);
      return c.json(seriesCard(c));
    } catch (err) {
      return failed(c, err);
    }
  });

  // --- Copying a series (SR6c) ---------------------------------------------------------------------
  //
  //   GET  /api/collections/:cid/series-catalog?q=&maker=        -> { results: [{ series, here }] }
  //   POST /api/collections/:cid/series-catalog/:catalogId/copy  -> { seriesId }
  //   POST /api/collections/:cid/series/:sid/catalog/link        { catalogId } -> card

  const FIND = '/api/collections/:collectionId/series-catalog';
  /** The catalog's series, or the response to send instead. */
  const fetchSeries = async (c: Context<CollectionEnv>, id: string) => {
    const found = await getClient().getSeries(id.slice(0, 60));
    if (found === null) return c.json({ error: 'not_found', ...say('server.catalog.seriesNotFound') }, 404);
    const parsed = CatalogSeriesInput.safeParse(found);
    if (!parsed.success) return c.json({ error: 'catalog_failed', ...say('server.catalog.unreadable') }, 502);
    return parsed.data;
  };

  routes.get(FIND, read, async (c) => {
    if (!lookupOn(c)) return lookupOff(c);
    const q = (c.req.query('q') ?? '').trim().slice(0, 200);
    const maker = (c.req.query('maker') ?? '').trim().slice(0, 120);
    if (q.length < 2 && !maker)
      return c.json({ error: 'validation_failed', ...say('server.catalog.seriesTypeSomething') }, 400);
    try {
      const found = await getClient().searchSeries({ q, maker });
      // One series this build can't read is left out rather than failing the search.
      const results = found.flatMap((x) => {
        const one = CatalogSeriesInput.safeParse(x);
        if (!one.success) return [];
        const s = one.data;
        return [
          {
            series: {
              id: s.id,
              name: s.name,
              manufacturerKey: s.manufacturerKey,
              description: s.description,
              licence: s.licence,
              credits: s.credits,
              places: s.entries.length,
              specials: s.entries.filter((e) => e.kind === 'special').length,
            },
            here: catalogSeriesHere(c.get('db'), c.get('collection').id, s),
          },
        ];
      });
      return c.json({ results });
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${FIND}/:catalogId/copy`, write, async (c) => {
    if (!lookupOn(c)) return lookupOff(c);
    try {
      const found = await fetchSeries(c, c.req.param('catalogId') ?? '');
      if (found instanceof Response) return found;
      return c.json({ seriesId: copyCatalogSeries(c.get('db'), ctx(c), found) });
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${SERIES}/link`, write, async (c) => {
    if (!lookupOn(c)) return lookupOff(c);
    const input = (await c.req.json().catch(() => null)) as { catalogId?: unknown } | null;
    if (typeof input?.catalogId !== 'string')
      return c.json({ error: 'validation_failed', fields: { catalogId: ['required'] } }, 400);
    try {
      const found = await fetchSeries(c, input.catalogId);
      if (found instanceof Response) return found;
      linkSeriesToCatalog(c.get('db'), ctx(c), c.req.param('seriesId') ?? '', found);
      return c.json(seriesCard(c));
    } catch (err) {
      return failed(c, err);
    }
  });

  // --- Updates and corrections (SR6d) -------------------------------------------------------------
  //
  //   POST /api/collections/:cid/series/:sid/catalog/updates              -> card + { update }
  //   POST /api/collections/:cid/series/:sid/catalog/corrections          { keys, sendId, sourceNote?, displayName?, agreeCc0? }
  //   POST /api/collections/:cid/series/:sid/catalog/corrections/dismiss  { key }
  //   POST /api/collections/:cid/series/:sid/catalog/corrections/show-again

  routes.post(`${SERIES}/updates`, write, async (c) => {
    if (!lookupOn(c)) return lookupOff(c);
    const db = c.get('db');
    const seriesId = c.req.param('seriesId') ?? '';
    const communityId = seriesCatalogCard(db, c.get('collection').id, seriesId).communityId;
    if (!communityId) return c.json({ error: 'validation_failed', ...say('server.catalog.seriesNotLinked') }, 409);
    try {
      const found = await fetchSeries(c, communityId);
      if (found instanceof Response) return found;
      const update = applySeriesUpdate(db, ctx(c), seriesId, found);
      return c.json({ ...seriesCard(c), update });
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${SERIES}/corrections`, write, async (c) => {
    const input = (await c.req.json().catch(() => null)) as (SendInput & { keys?: unknown }) | null;
    const stop = mayNotSend(c, input);
    if (stop || !input) return stop ?? c.json({ error: 'validation_failed' }, 400);
    if (!Array.isArray(input.keys) || !input.keys.every((k) => typeof k === 'string') || input.keys.length > 1000)
      return c.json({ error: 'validation_failed', fields: { keys: ['required'] } }, 400);
    const db = c.get('db');
    const seriesId = c.req.param('seriesId') ?? '';
    const built = buildSeriesCorrection(db, c.get('collection').id, seriesId, input.keys as string[], noteOf(input));
    try {
      const submitter = await submitterFor(c, db, input);
      if (submitter instanceof Response) return submitter;
      const answer = await getClient().submitSeries(submitter.key, { ...built.send, sendId: input.sendId });
      if (!answer.ok) return refused(c, answer.problems);
      keyUsed(db);
      markSeriesCorrectionSent(db, ctx(c), seriesId, built, answer.id);
      return c.json(seriesCard(c));
    } catch (err) {
      return failed(c, err);
    }
  });

  routes.post(`${SERIES}/corrections/dismiss`, write, async (c) => {
    const input = (await c.req.json().catch(() => null)) as { key?: unknown } | null;
    if (typeof input?.key !== 'string' || input.key.length > 200)
      return c.json({ error: 'validation_failed', fields: { key: ['required'] } }, 400);
    dismissSeriesCorrection(c.get('db'), ctx(c), c.req.param('seriesId') ?? '', input.key);
    return c.json(seriesCard(c));
  });

  routes.post(`${SERIES}/corrections/show-again`, write, (c) => {
    dismissSeriesCorrection(c.get('db'), ctx(c), c.req.param('seriesId') ?? '', null);
    return c.json(seriesCard(c));
  });

  routes.post(`${SERIES}/offers`, write, async (c) => {
    const input = (await c.req.json().catch(() => null)) as { key?: unknown; choice?: unknown } | null;
    if (typeof input?.key !== 'string' || (input.choice !== 'apply' && input.choice !== 'keep'))
      return c.json({ error: 'validation_failed', fields: { key: ['required'], choice: ['apply or keep'] } }, 400);
    answerSeriesOffer(c.get('db'), ctx(c), c.req.param('seriesId') ?? '', input.key, input.choice);
    return c.json(seriesCard(c));
  });

  return routes;
}

/**
 * The install's submit key, for administrators (Settings → Admin):
 *   GET  /api/admin/catalog-key          -> { displayName, state: none|ok|blocked|unknown|unreachable, reference }
 *   POST /api/admin/catalog-key/credit   { displayName?, credit?, agreePublic? } -> rename, or show/hide the name publicly
 *   POST /api/admin/catalog-key/forget   -> only when the catalog says it doesn't know the key
 * A blocked key is never forgotten: the administrator writes to the maintainer quoting the
 * reference (the maintainer, 2026-12-12). The key itself never leaves the server.
 */
export function catalogKeyRoutes(getDb: () => Db | null, getClient: () => CatalogClient) {
  const routes = new Hono<AuthEnv>();
  const admin: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'unauthenticated' }, 401);
    if (c.get('apiToken')) return c.json({ error: 'forbidden', ...say('server.catalogSend.browserOnly') }, 403);
    if (!user.isInstanceAdmin) return c.json({ error: 'forbidden', ...say('server.catalogSend.adminsOnly') }, 403);
    if (!getDb()) return c.json({ error: 'starting' }, 503);
    return next();
  };
  const ask = async (key: string) => {
    try {
      return await getClient().keyStatus(key);
    } catch (err) {
      if (err instanceof CatalogError) return { state: 'unreachable' as const, reference: null };
      throw err;
    }
  };
  routes.get('/api/admin/catalog-key', admin, async (c) => {
    const submitter = getInstallSetting(getDb() as Db, 'catalog.submitter');
    if (!submitter) return c.json({ displayName: null, state: 'none', reference: null });
    const answer = await ask(submitter.key);
    // The catalog is the authority on the name (a rename whose answer was lost, a restored
    // backup, its own tidying of spaces): keep this copy in step.
    const shown = 'displayName' in answer && answer.displayName ? answer.displayName : submitter.displayName;
    if (shown !== submitter.displayName)
      setInstallSetting(getDb() as Db, 'catalog.submitter', { key: submitter.key, displayName: shown });
    return c.json({ ...answer, displayName: shown });
  });
  // How the install is credited: rename, or choose whether the name is shown (§6.8). The catalog
  // decides (taken, reserved…); the install keeps its copy of the name in step.
  routes.post('/api/admin/catalog-key/credit', admin, async (c) => {
    const db = getDb() as Db;
    const submitter = getInstallSetting(db, 'catalog.submitter');
    if (!submitter) return c.json({ error: 'no_key', ...say('server.catalogSend.noKey') }, 409);
    const input = (await c.req.json().catch(() => null)) as {
      displayName?: unknown;
      credit?: unknown;
      agreePublic?: unknown;
    } | null;
    const change = {
      ...(typeof input?.displayName === 'string' ? { displayName: input.displayName.trim().slice(0, 60) } : {}),
      ...(typeof input?.credit === 'boolean' ? { credit: input.credit } : {}),
      ...(typeof input?.agreePublic === 'boolean' ? { agreePublic: input.agreePublic } : {}),
    };
    if (!Object.keys(change).length) return c.json({ error: 'validation_failed' }, 400);
    try {
      const done = await getClient().changeCredit(submitter.key, change);
      if (done.displayName !== submitter.displayName)
        setInstallSetting(db, 'catalog.submitter', { key: submitter.key, displayName: done.displayName });
      return c.json(done);
    } catch (err) {
      if (err instanceof NameRefusedError)
        return c.json({ error: 'name_refused', code: err.code, ...say('server.catalogSend.nameRefused') }, 400);
      if (err instanceof KeyRefusedError)
        return c.json({ error: 'key_refused', ...say('server.catalogSend.keyRefused') }, 409);
      if (err instanceof CatalogError) return c.json({ error: 'catalog_failed', ...say(err.key, err.params) }, 502);
      throw err;
    }
  });
  routes.post('/api/admin/catalog-key/forget', admin, async (c) => {
    const db = getDb() as Db;
    const submitter = getInstallSetting(db, 'catalog.submitter');
    if (!submitter) return c.json({ forgotten: false, waitingReset: 0 });
    // Asked now, not taken from an earlier answer: a key blocked meanwhile stays.
    const status = await ask(submitter.key);
    if (status.state !== 'unknown')
      return c.json({ error: 'key_known', state: status.state, ...say('server.catalogSend.keyNotForgettable') }, 409);
    const user = c.get('user');
    const actor = { kind: 'user' as const, userId: user?.id ?? null };
    // Only the key that was checked: if another request forgot it and a send made a new key
    // while the catalog answered, the new one and its waiting products stay (Codex adversarial
    // review of 5315b80).
    const waitingReset = db.transaction((tx) => {
      const t = tx as unknown as Db;
      if (getInstallSetting(t, 'catalog.submitter')?.key !== submitter.key) return null;
      const n = forgetCatalogSubmissions(t, actor) + forgetSeriesSubmissions(t, actor);
      setInstallSetting(t, 'catalog.submitter', null);
      return n;
    });
    if (waitingReset === null) return c.json({ forgotten: false, waitingReset: 0 });
    return c.json({ forgotten: true, waitingReset });
  });
  return routes;
}
