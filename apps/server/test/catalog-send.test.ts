// Sending one product to the community catalog from its item page (D4 S4).

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type CatalogProduct,
  createItem,
  createProduct,
  createReference,
  getInstallSetting,
  setInstallSetting,
  setProductContents,
  updateProduct,
} from '@railtally/core';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../src/auth/api-tokens.ts';
import {
  type CatalogClient,
  CatalogError,
  KeyRefusedError,
  type KeyStatus,
  NameRefusedError,
  type SeriesSubmitAnswer,
  type SubmitAnswer,
} from '../src/catalog-client.ts';
import { allowed } from '../src/demo-sandboxes.ts';
import { FileStore } from '../src/files/store.ts';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const KEY = 'rtk_abcdefghijklmnopqrstuvwxyz012345';

const published: CatalogProduct = {
  id: '01a22ce3-0000-7000-8000-0000000000aa',
  revision: 1,
  category: 'rolling_stock',
  manufacturerKey: 'mfr:test-atlas',
  productLineKey: null,
  catalogNumber: '50005840',
  scaleKey: null,
  name: 'Cylindrical covered hopper',
  roadNameKey: null,
  roadNumber: null,
  reportingMark: null,
  carTypeKey: null,
  prototypeModelKey: null,
  trackSystemKey: null,
  piecesPerPack: 1,
  isKit: false,
  releases: [],
  identifiers: [],
  contents: [],
  licence: 'CC0-1.0',
  credit: null,
};

function fakeCatalog() {
  const calls: { op: string; args: unknown[] }[] = [];
  let submitAnswer: SubmitAnswer | Error = { ok: true, items: [{ ref: 'p1', id: 'sub-1' }] };
  let statusAnswer: unknown[] = [];
  let keyGate: Promise<void> = Promise.resolve();
  let nameAnswer: Error | null = null;
  let keyState: KeyStatus | Error = { state: 'ok', reference: 'RTK-0000ABCD' };
  let photoAnswer: { status: 'pending' | 'approved' | 'rejected' | 'removed'; note: string | null } = {
    status: 'pending',
    note: null,
  };
  let keyStatusGate: Promise<void> = Promise.resolve();
  let keyStatusAsked: (key: string) => void = () => {};
  let lookupGate: Promise<void> = Promise.resolve();
  let seriesAnswer: SeriesSubmitAnswer | Error = { ok: true, id: 'ssub-1' };
  let seriesStatusAnswer: unknown[] = [];
  const client: CatalogClient = {
    async search() {
      return [];
    },
    async get(id) {
      calls.push({ op: 'get', args: [id] });
      return id === published.id ? published : null;
    },
    async lookup(items) {
      calls.push({ op: 'lookup', args: [items] });
      await lookupGate;
      return items.map(() => ({ productId: published.id, revision: 1, similar: [] }));
    },
    async newKey(name, credit) {
      calls.push({ op: 'newKey', args: [name, credit] });
      await keyGate;
      if (nameAnswer) throw nameAnswer;
      return KEY;
    },
    async checkName(name, key) {
      calls.push({ op: 'checkName', args: [name, key] });
      return name.toLowerCase() === 'taken' ? { available: false, code: 'taken' } : { available: true, name };
    },
    async changeCredit(key, change) {
      calls.push({ op: 'changeCredit', args: [key, change] });
      if (nameAnswer) throw nameAnswer;
      return { displayName: change.displayName ?? 'Tester', credit: change.credit ?? false };
    },
    async submit(key, input) {
      calls.push({ op: 'submit', args: [key, input] });
      if (submitAnswer instanceof Error) throw submitAnswer;
      return submitAnswer;
    },
    async status(key, ids) {
      calls.push({ op: 'status', args: [key, ids] });
      return statusAnswer.filter((a) => ids.includes((a as { id: string }).id));
    },
    async sendPhoto(key, catalogId, input) {
      calls.push({ op: 'sendPhoto', args: [key, catalogId, input.sendId, input.bytes.length] });
      return { ok: true, id: 'photo-1', status: 'pending' };
    },
    async photoStatus(key, id) {
      calls.push({ op: 'photoStatus', args: [key, id] });
      return photoAnswer;
    },
    async keyStatus(key) {
      calls.push({ op: 'keyStatus', args: [key] });
      keyStatusAsked(key);
      const state = keyState;
      await keyStatusGate;
      if (state instanceof Error) throw state;
      return state;
    },
    async submitSeries(key, input) {
      calls.push({ op: 'submitSeries', args: [key, input] });
      if (seriesAnswer instanceof Error) throw seriesAnswer;
      return seriesAnswer;
    },
    async searchSeries() {
      return [];
    },
    async getSeries() {
      return null;
    },
    async barcodePrefixes() {
      return [];
    },
    async seriesStatus(key, ids) {
      calls.push({ op: 'seriesStatus', args: [key, ids] });
      return seriesStatusAnswer.filter((a) => ids.includes((a as { id: string }).id));
    },
  };
  return {
    client,
    calls,
    answerSubmit: (a: SubmitAnswer | Error) => {
      submitAnswer = a;
    },
    answerStatus: (a: unknown[]) => {
      statusAnswer = a;
    },
    answerSeries: (a: SeriesSubmitAnswer | Error) => {
      seriesAnswer = a;
    },
    answerSeriesStatus: (a: unknown[]) => {
      seriesStatusAnswer = a;
    },
    answerPhoto: (a: typeof photoAnswer) => {
      photoAnswer = a;
    },
    answerKey: (a: KeyStatus | Error) => {
      keyState = a;
    },
    holdKeyStatus: (gate: Promise<void>) => {
      keyStatusGate = gate;
    },
    /** Resolves with the key the next key-status check asks about. */
    nextKeyStatus: () => new Promise<string>((r) => (keyStatusAsked = r)),
    answerName: (e: Error | null) => {
      nameAnswer = e;
    },
    holdKey: (gate: Promise<void>) => {
      keyGate = gate;
    },
    holdLookup: (gate: Promise<void>) => {
      lookupGate = gate;
    },
  };
}

async function world(opts: { lookup?: boolean; submit?: boolean; files?: FileStore } = {}) {
  const fake = fakeCatalog();
  const t = await ownerApp({ catalog: fake.client, ...(opts.files ? { files: opts.files } : {}) });
  const ctx = { collectionId: t.collectionId, actor: { kind: 'user' as const, userId: t.userId } };
  const maker = createReference(t.db, ctx, 'manufacturer', { name: 'Test Atlas' });
  t.db.$client.prepare('update manufacturers set global_key = ? where id = ?').run('mfr:test-atlas', maker.id);
  const product = createProduct(t.db, ctx, {
    category: 'rolling_stock',
    name: 'Covered hopper',
    manufacturerId: maker.id,
    catalogNumber: '50005840',
    description: 'My notes about it',
  }).product;
  const admin = (payload: Record<string, boolean>) =>
    t.app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { origin: 'http://localhost:8080', cookie: t.cookie, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  if (opts.lookup ?? true) await admin({ catalogLookup: true });
  if (opts.submit ?? true) await admin({ catalogSubmit: true });
  const path = `/products/${product.id}/catalog`;
  return { ...t, ...fake, ctx, product, path, admin };
}

describe('sending from the item page', () => {
  it('is off until both switches are on, and the card says so', async () => {
    const w = await world({ submit: false });
    expect(await body(w.send('GET', w.path))).toMatchObject({ lookupOn: true, submitOn: false, state: 'none' });
    const res = await w.send('POST', `${w.path}/send`, { sendId: 'send-00000001' });
    expect(res.status).toBe(409);
    expect((await body(w.send('GET', '/settings'))).install).toMatchObject({
      catalogSubmit: false,
      catalogSent: false,
    });
  });

  it('first send makes the key with a name and CC0, sends only the facts, and marks it sent', async () => {
    const w = await world();
    const preview = await body(w.send('GET', `${w.path}/preview`));
    expect(preview.items).toHaveLength(1);
    expect(JSON.stringify(preview)).not.toContain('My notes');

    const noName = await w.send('POST', `${w.path}/send`, { sendId: 'send-00000001' });
    expect(noName.status).toBe(400);
    expect((await body(noName)).error).toBe('needs_name');
    expect(w.calls).toEqual([]);

    const sent = await w.send('POST', `${w.path}/send`, {
      sendId: 'send-00000001',
      sourceNote: 'From the box',
      displayName: 'Ada',
      agreeCc0: true,
    });
    expect(sent.status).toBe(200);
    const card = await body(sent);
    expect(card).toMatchObject({ state: 'submitted', submitterName: 'Ada' });
    expect(JSON.stringify(card)).not.toContain(KEY);
    expect(w.calls.map((c) => c.op)).toEqual(['newKey', 'submit']);
    // Settings learns only that a key exists (for the turning-off note), never the key.
    const settings = await body(w.send('GET', '/settings'));
    expect(settings.install.catalogSent).toBe(true);
    expect(JSON.stringify(settings)).not.toContain(KEY);
    const [key, payload] = (w.calls[1]?.args ?? []) as [string, { sendId: string; items: { sourceNote: string }[] }];
    expect(key).toBe(KEY);
    expect(payload.sendId).toBe('send-00000001');
    expect(payload.items[0]?.sourceNote).toBe('From the box');
    expect(JSON.stringify(payload)).not.toContain('My notes');
  });

  it('refuses an API token, even with full write', async () => {
    const w = await world();
    const token = createApiToken(w.db, {
      userId: w.userId,
      collectionId: w.collectionId,
      name: 'Claude',
      level: 'write',
      expiresInDays: null,
    }).token;
    const res = await w.send(
      'POST',
      `${w.path}/send`,
      { sendId: 'send-00000001', displayName: 'Ada', agreeCc0: true },
      { authorization: `Bearer ${token}` },
    );
    expect(res.status).toBe(403);
    expect(w.calls).toEqual([]);
  });

  it('marks nothing when the catalog refuses, and passes its reasons on', async () => {
    const w = await world();
    w.answerSubmit({ ok: false, problems: [{ ref: 'p1', message: 'Unknown manufacturer key' }] });
    const res = await w.send('POST', `${w.path}/send`, { sendId: 'send-00000002', displayName: 'Ada', agreeCc0: true });
    expect(res.status).toBe(422);
    expect((await body(res)).problems).toEqual([{ ref: 'p1', message: 'Unknown manufacturer key' }]);
    expect((await body(w.send('GET', w.path))).state).toBe('none');

    w.answerSubmit(new KeyRefusedError('unknown', null));
    const unknown = await w.send('POST', `${w.path}/send`, { sendId: 'send-00000003' });
    expect(unknown.status).toBe(409);
    expect((await body(unknown)).error).toBe('key_refused');
    // A blocked install is told how to write in, with its reference (the maintainer, 2026-12-12).
    w.answerSubmit(new KeyRefusedError('blocked', 'RTK-0000ABCD'));
    const blocked = await body(w.send('POST', `${w.path}/send`, { sendId: 'send-00000004' }));
    expect(blocked).toMatchObject({ error: 'key_blocked', reference: 'RTK-0000ABCD' });
    expect(blocked.message).toContain('info@railtally.com');
    expect(blocked.message).toContain('RTK-0000ABCD');

    w.answerSubmit(new CatalogError('server.catalog.unreachable'));
    expect((await w.send('POST', `${w.path}/send`, { sendId: 'send-00000005' })).status).toBe(502);
  });

  it('check asks for the answer to what was sent, and links an approved product', async () => {
    const w = await world();
    await w.send('POST', `${w.path}/send`, { sendId: 'send-00000001', displayName: 'Ada', agreeCc0: true });
    w.answerStatus([
      {
        id: 'sub-1',
        status: 'approved',
        reviewNote: 'Name as on the box.',
        publishedId: published.id,
        publishedRevision: 1,
        published,
        corrected: { name: {} },
        waitingForListEntry: false,
        withdrawn: false,
      },
    ]);
    const card = await body(w.send('POST', `${w.path}/check`));
    expect(w.calls.at(-1)).toEqual({ op: 'status', args: [KEY, ['sub-1']] });
    expect(card).toMatchObject({ source: 'community', state: 'approved', communityId: published.id });
    expect(card.offers).toEqual([{ field: 'name', mine: 'Covered hopper', catalog: 'Cylindrical covered hopper' }]);

    const applied = await body(w.send('POST', `${w.path}/offers`, { field: 'name', choice: 'apply' }));
    expect(applied.offers).toEqual([]);
  });

  it('check looks the product up, and Link to the catalog’s copy links it', async () => {
    const w = await world({ submit: false });
    const card = await body(w.send('POST', `${w.path}/check`));
    expect(card.lookup).toEqual({
      productId: published.id,
      revision: 1,
      similar: [],
      asked: { maker: 'mfr:test-atlas', catalog: '50005840', road: null },
    });
    expect(w.calls[0]).toEqual({
      op: 'lookup',
      args: [[{ maker: 'mfr:test-atlas', catalog: '50005840', road: null }]],
    });
    const version = (await body(w.send('GET', `/products/${w.product.id}`))).version;
    const other = await w.send('POST', `${w.path}/link`, {
      catalogId: '01a22ce3-0000-7000-8000-0000000000bb',
      version,
    });
    expect(other.status).toBe(404);
    const linked = await body(w.send('POST', `${w.path}/link`, { catalogId: published.id, version }));
    expect(linked).toMatchObject({ source: 'community', communityId: published.id });
    expect(linked.offers.map((o: { field: string }) => o.field)).toEqual(['name']);
  });

  it('two first sends at once share one key (Codex review of ed9de69)', async () => {
    const w = await world();
    const ctx = w.ctx;
    const second = createProduct(w.db, ctx, {
      category: 'rolling_stock',
      name: 'Box car',
      manufacturerId: w.product.manufacturerId,
      catalogNumber: '50005999',
    }).product;
    // biome-ignore lint/suspicious/noConfusingVoidType: replaced by a Promise resolver, which returns void
    let open = () => undefined as void;
    w.holdKey(
      new Promise<void>((r) => {
        open = r;
      }),
    );
    const a = w.send('POST', `${w.path}/send`, { sendId: 'send-0000000a', displayName: 'Ada', agreeCc0: true });
    const b = w.send('POST', `/products/${second.id}/catalog/send`, {
      sendId: 'send-0000000b',
      displayName: 'Ada',
      agreeCc0: true,
    });
    await new Promise((r) => setTimeout(r, 20));
    open();
    expect((await a).status).toBe(200);
    expect((await b).status).toBe(200);
    expect(w.calls.filter((c) => c.op === 'newKey')).toHaveLength(1);
  });

  it('asks for a big pack’s answers 100 at a time', async () => {
    const w = await world();
    const ctx = w.ctx;
    const pieces = Array.from(
      { length: 101 },
      (_, n) =>
        createProduct(w.db, ctx, {
          category: 'rolling_stock',
          name: `Car ${n}`,
          manufacturerId: w.product.manufacturerId,
          catalogNumber: `P-${n}`,
        }).product,
    );
    w.db.$client.prepare('update products set pieces_per_pack = 101 where id = ?').run(w.product.id);
    setProductContents(
      w.db,
      ctx,
      w.product.id,
      pieces.map((p) => ({ childProductId: p.id, quantity: 1 })),
    );
    const mark = w.db.$client.prepare(
      "update products set catalog_send_state = 'submitted', catalog_submission_id = ? where id = ?",
    );
    mark.run('sub-pack', w.product.id);
    pieces.forEach((p, n) => {
      mark.run(`sub-${n}`, p.id);
    });
    setInstallSetting(w.db, 'catalog.submitter', { key: KEY, displayName: 'Ada' });
    w.answerStatus(
      [...pieces.map((_, n) => `sub-${n}`), 'sub-pack'].map((id) => ({
        id,
        status: 'rejected',
        reviewNote: 'No',
        publishedId: null,
        publishedRevision: null,
        published: null,
        corrected: null,
        waitingForListEntry: false,
        withdrawn: false,
      })),
    );
    expect((await w.send('POST', `${w.path}/check`)).status).toBe(200);
    const asked = w.calls.filter((c) => c.op === 'status').map((c) => (c.args[1] as string[]).length);
    expect(asked).toEqual([100, 2]);
    expect((await body(w.send('GET', `/products/${pieces[100]?.id}/catalog`))).state).toBe('rejected');
  });

  it('forgets a lookup answer when the product changed while it was asked (Codex review of ed9de69)', async () => {
    const w = await world({ submit: false });
    // biome-ignore lint/suspicious/noConfusingVoidType: replaced by a Promise resolver, which returns void
    let open = () => undefined as void;
    w.holdLookup(
      new Promise<void>((r) => {
        open = r;
      }),
    );
    const checking = w.send('POST', `${w.path}/check`);
    await new Promise((r) => setTimeout(r, 20));
    updateProduct(w.db, w.ctx, w.product.id, { version: w.product.version, catalogNumber: '50005841' });
    open();
    expect((await body(checking)).lookup).toBeNull();
  });

  it('dismisses and shows again', async () => {
    const w = await world();
    expect((await body(w.send('POST', `${w.path}/dismiss`))).state).toBe('dismissed');
    expect((await body(w.send('POST', `${w.path}/show-again`))).state).toBe('none');
  });

  it('is closed to demo visitors where it reaches the catalog', () => {
    for (const op of ['send', 'check', 'link', 'correct'])
      expect(allowed('POST', `/api/collections/c1/products/p1/catalog/${op}`, 'c1')).toBe(false);
    for (const op of ['send', 'check'])
      expect(allowed('POST', `/api/collections/c1/catalog/products/${op}`, 'c1')).toBe(false);
    expect(allowed('POST', '/api/collections/c1/products/p1/catalog/dismiss', 'c1')).toBe(true);
  });
});

describe('corrections and the bulk page (D4 S5)', () => {
  /** A product linked to `published`, then renamed: a correction to suggest. */
  async function copied() {
    const w = await world({ submit: true });
    await w.send('POST', `${w.path}/check`);
    const version = (await body(w.send('GET', `/products/${w.product.id}`))).version;
    await w.send('POST', `${w.path}/link`, { catalogId: published.id, version });
    await w.send('POST', `${w.path}/offers`, { field: 'name', choice: 'apply' });
    const now = await body(w.send('GET', `/products/${w.product.id}`));
    updateProduct(w.db, w.ctx, w.product.id, { version: now.version, name: 'Covered hopper, 3-bay' });
    w.calls.length = 0;
    return w;
  }

  it('offers the correction on the card and sends it as an update', async () => {
    const w = await copied();
    const card = await body(w.send('GET', w.path));
    expect(card.corrections).toEqual([
      { field: 'name', catalog: 'Cylindrical covered hopper', mine: 'Covered hopper, 3-bay' },
    ]);
    w.answerSubmit({ ok: true, items: [{ ref: 'p1', id: 'corr-1' }] });
    const res = await w.send('POST', `${w.path}/correct`, {
      sendId: 'send-0000000c',
      fields: ['name'],
      displayName: 'Ada',
      agreeCc0: true,
    });
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({ state: 'submitted', corrections: [] });
    const [, payload] = (w.calls.find((c) => c.op === 'submit')?.args ?? []) as [string, { items: unknown[] }];
    expect(payload.items).toEqual([
      {
        kind: 'update',
        ref: 'p1',
        productId: published.id,
        baseRevision: 1,
        changes: { name: 'Covered hopper, 3-bay' },
        unlisted: [],
        sourceNote: null,
      },
    ]);
  });

  it('points the copy to the product that replaced it when the catalog says so', async () => {
    const w = await copied();
    const survivor = { ...published, id: '01a22ce3-0000-7000-8000-0000000000dd', name: 'Covered hopper (merged)' };
    const get = w.client.get;
    w.client.get = async (id) => (id === survivor.id ? survivor : get(id));
    w.answerSubmit({
      ok: false,
      problems: [{ ref: 'p1', message: 'the catalog replaced that product', replacedBy: survivor.id }],
    });
    const res = await w.send('POST', `${w.path}/correct`, {
      sendId: 'send-0000000d',
      fields: ['name'],
      displayName: 'Ada',
      agreeCc0: true,
    });
    expect(res.status).toBe(409);
    const card = await body(res);
    expect(card).toMatchObject({ error: 'replaced', communityId: survivor.id });
    expect(card.offers.map((o: { field: string }) => o.field)).toEqual(['name']);
  });

  it('dismisses a correction for its value', async () => {
    const w = await copied();
    expect((await body(w.send('POST', `${w.path}/corrections/dismiss`, { field: 'name' }))).corrections).toEqual([]);
  });

  it('lists the collection’s own products, checks them in one request, sends the ticked ones', async () => {
    const w = await world();
    const ctx = w.ctx;
    const other = createProduct(w.db, ctx, {
      category: 'rolling_stock',
      name: 'Box car',
      manufacturerId: w.product.manufacturerId,
      catalogNumber: '50005999',
    }).product;
    // The bulk page lists only products an item uses (the maintainer, 2026-12-12).
    for (const p of [w.product, other]) createItem(w.db, ctx, { productId: p.id });
    const listed = await body(w.send('GET', '/catalog/products'));
    expect(listed.rows.map((r: { productId: string }) => r.productId).sort()).toEqual([w.product.id, other.id].sort());
    const checked = await body(w.send('POST', '/catalog/products/check', { productIds: [w.product.id, other.id] }));
    expect(w.calls.filter((c) => c.op === 'lookup')).toHaveLength(1);
    expect(checked.rows.every((r: { lookup: unknown }) => r.lookup !== null)).toBe(true);

    w.answerSubmit({
      ok: true,
      items: [
        { ref: 'p1', id: 'sub-a' },
        { ref: 'p2', id: 'sub-b' },
      ],
    });
    const sent = await w.send('POST', '/catalog/products/send', {
      sendId: 'send-0000000e',
      productIds: [w.product.id, other.id],
      displayName: 'Ada',
      agreeCc0: true,
    });
    expect(sent.status).toBe(200);
    expect((await body(sent)).rows.map((r: { state: string }) => r.state)).toEqual(['submitted', 'submitted']);

    expect((await w.send('POST', '/catalog/products/check', { productIds: [] })).status).toBe(400);
    expect((await w.send('POST', '/catalog/products/check', { productIds: ['not-mine'] })).status).toBe(404);
  });

  it('shows dismissed products again, all or the ticked ones', async () => {
    const w = await world();
    createItem(w.db, w.ctx, { productId: w.product.id });
    await w.send('POST', `${w.path}/dismiss`);
    const back = await body(w.send('POST', '/catalog/products/show-dismissed', {}));
    expect(back.rows[0].state).toBe('none');
  });
});

describe("the install's catalog key on Settings → Admin (the maintainer, 2026-12-12)", () => {
  const adminCall = (w: Awaited<ReturnType<typeof world>>, method: string, path: string) =>
    w.app.request(path, {
      method,
      headers: { origin: 'http://localhost:8080', cookie: w.cookie, 'content-type': 'application/json' },
    });

  it('shows a blocked key with its reference and never forgets it; forgets an unknown one', async () => {
    const w = await world();
    expect(await body(adminCall(w, 'GET', '/api/admin/catalog-key'))).toEqual({
      displayName: null,
      state: 'none',
      reference: null,
    });
    await w.send('POST', `${w.path}/send`, { sendId: 'send-00000101', displayName: 'Ada', agreeCc0: true });
    expect((await body(w.send('GET', w.path))).state).toBe('submitted');

    w.answerKey({ state: 'blocked', reference: 'RTK-0000ABCD' });
    expect(await body(adminCall(w, 'GET', '/api/admin/catalog-key'))).toEqual({
      displayName: 'Ada',
      state: 'blocked',
      reference: 'RTK-0000ABCD',
    });
    const refused = await adminCall(w, 'POST', '/api/admin/catalog-key/forget');
    expect(refused.status).toBe(409);
    expect((await body(refused)).error).toBe('key_known');
    // Nor while the catalog can't be asked.
    w.answerKey(new CatalogError('server.catalog.unreachable'));
    expect((await adminCall(w, 'POST', '/api/admin/catalog-key/forget')).status).toBe(409);
    expect(getInstallSetting(w.db, 'catalog.submitter')?.displayName).toBe('Ada');
    expect((await body(w.send('GET', w.path))).state).toBe('submitted');

    // The catalog was reset: it doesn't know the key. Forgetting it lets the product go again.
    w.answerKey({ state: 'unknown', reference: null });
    expect(await body(adminCall(w, 'POST', '/api/admin/catalog-key/forget'))).toEqual({
      forgotten: true,
      waitingReset: 1,
    });
    expect(getInstallSetting(w.db, 'catalog.submitter')).toBeNull();
    expect((await body(w.send('GET', w.path))).state).toBe('none');
  });

  it('a late forget leaves a key made meanwhile alone (Codex adversarial review of 5315b80)', async () => {
    const w = await world();
    await w.send('POST', `${w.path}/send`, { sendId: 'send-00000201', displayName: 'Ada', agreeCc0: true });
    w.answerKey({ state: 'unknown', reference: null });
    let release = () => {};
    w.holdKeyStatus(new Promise<void>((r) => (release = r)));
    const asked = w.nextKeyStatus();
    const late = adminCall(w, 'POST', '/api/admin/catalog-key/forget');
    // The route is waiting for the catalog about the old key.
    expect(await asked).toBe(getInstallSetting(w.db, 'catalog.submitter')?.key);
    // Meanwhile another forget went through and a send made a new key and is waiting.
    setInstallSetting(w.db, 'catalog.submitter', { key: 'rtk_newnewnewnewnewnewnewnew', displayName: 'Ada' });
    release();
    expect(await body(late)).toEqual({ forgotten: false, waitingReset: 0 });
    expect(getInstallSetting(w.db, 'catalog.submitter')?.key).toBe('rtk_newnewnewnewnewnewnewnew');
    expect((await body(w.send('GET', w.path))).state).toBe('submitted');
  });

  it('is for administrators with a browser login only', async () => {
    const w = await world();
    const res = await w.app.request('/api/admin/catalog-key', { headers: {} });
    expect(res.status).toBe(401);
  });
});

describe('crediting the name (docs/community-catalog.md §6.8)', () => {
  const adminPost = (w: Awaited<ReturnType<typeof world>>, path: string, payload: unknown) =>
    w.app.request(path, {
      method: 'POST',
      headers: { origin: 'http://localhost:8080', cookie: w.cookie, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

  it('asks the catalog for a credited key only when the person chose it and ticked that the name is public', async () => {
    const w = await world();
    const base = { sendId: 'send-00000201', displayName: 'Ada', agreeCc0: true };
    const unticked = await w.send('POST', `${w.path}/send`, { ...base, credit: true });
    expect(unticked.status).toBe(400);
    expect((await body(unticked)).error).toBe('needs_name');
    expect(w.calls).toEqual([]);
    expect((await w.send('POST', `${w.path}/send`, { ...base, credit: true, agreePublic: true })).status).toBe(200);
    expect(w.calls[0]).toEqual({ op: 'newKey', args: ['Ada', { credit: true, agreePublic: true }] });
  });

  it('keeps the name private when the request doesn’t say otherwise', async () => {
    const w = await world();
    await w.send('POST', `${w.path}/send`, { sendId: 'send-00000202', displayName: 'Ada', agreeCc0: true });
    expect(w.calls[0]).toEqual({ op: 'newKey', args: ['Ada', { credit: false, agreePublic: false }] });
  });

  it('passes on the catalog’s reason when it won’t take the name, and sends nothing', async () => {
    const w = await world();
    w.answerName(new NameRefusedError('taken'));
    const res = await w.send('POST', `${w.path}/send`, {
      sendId: 'send-00000203',
      displayName: 'Ada',
      agreeCc0: true,
      credit: true,
      agreePublic: true,
    });
    expect(res.status).toBe(400);
    expect(await body(res)).toMatchObject({ error: 'name_refused', code: 'taken' });
    expect(w.calls.map((c) => c.op)).toEqual(['newKey']);
    expect((await body(w.send('GET', w.path))).state).toBe('none');
  });

  it('checks a name while it is typed', async () => {
    const w = await world();
    const check = (name: string) => w.send('GET', `/catalog/name-check?name=${encodeURIComponent(name)}`);
    expect(await body(check('Sam'))).toEqual({ available: true, name: 'Sam' });
    expect(await body(check('taken'))).toEqual({ available: false, code: 'taken' });
    const off = await world({ lookup: false, submit: false });
    expect((await off.send('GET', '/catalog/name-check?name=Sam')).status).toBe(409);
  });

  it('renames or hides the name from Settings, keeping the install’s copy in step', async () => {
    const w = await world();
    expect((await adminPost(w, '/api/admin/catalog-key/credit', { credit: true })).status).toBe(409);
    await w.send('POST', `${w.path}/send`, { sendId: 'send-00000204', displayName: 'Ada', agreeCc0: true });
    const done = await adminPost(w, '/api/admin/catalog-key/credit', {
      displayName: 'Ada L',
      credit: true,
      agreePublic: true,
    });
    expect(await body(done)).toEqual({ displayName: 'Ada L', credit: true });
    expect(w.calls.at(-1)).toEqual({
      op: 'changeCredit',
      args: [KEY, { displayName: 'Ada L', credit: true, agreePublic: true }],
    });
    expect((await body(w.send('GET', w.path))).submitterName).toBe('Ada L');
    w.answerName(new NameRefusedError('reserved'));
    const refused = await adminPost(w, '/api/admin/catalog-key/credit', { displayName: 'Admin' });
    expect(refused.status).toBe(400);
    expect(await body(refused)).toMatchObject({ error: 'name_refused', code: 'reserved' });
    expect((await adminPost(w, '/api/admin/catalog-key/credit', {})).status).toBe(400);
  });

  it('a first send that failed and is tried again anonymously makes the key anonymous (Codex review of c4f98be)', async () => {
    const w = await world();
    w.answerSubmit(new CatalogError('server.catalog.unreachable'));
    const first = { sendId: 'send-00000301', displayName: 'Ada', agreeCc0: true, credit: true, agreePublic: true };
    expect((await w.send('POST', `${w.path}/send`, first)).status).toBe(502);
    w.answerSubmit({ ok: true, items: [{ ref: 'p1', id: 'sub-1' }] });
    const retry = { sendId: 'send-00000302', displayName: 'Ada', agreeCc0: true, credit: false };
    expect((await w.send('POST', `${w.path}/send`, retry)).status).toBe(200);
    expect(w.calls.filter((c) => c.op === 'changeCredit')).toEqual([
      { op: 'changeCredit', args: [KEY, { displayName: 'Ada', credit: false, agreePublic: false }] },
    ]);
  });

  it('two first sends at once with different choices each get their own choice applied', async () => {
    const w = await world();
    const second = createProduct(w.db, w.ctx, {
      category: 'rolling_stock',
      name: 'Box car',
      manufacturerId: w.product.manufacturerId,
      catalogNumber: '50005998',
    }).product;
    // biome-ignore lint/suspicious/noConfusingVoidType: replaced by a Promise resolver, which returns void
    let open = () => undefined as void;
    w.holdKey(
      new Promise<void>((r) => {
        open = r;
      }),
    );
    const a = w.send('POST', `${w.path}/send`, {
      sendId: 'send-00000303',
      displayName: 'Ada',
      agreeCc0: true,
      credit: true,
      agreePublic: true,
    });
    const b = w.send('POST', `/products/${second.id}/catalog/send`, {
      sendId: 'send-00000304',
      displayName: 'Ada',
      agreeCc0: true,
      credit: false,
    });
    await new Promise((r) => setTimeout(r, 20));
    open();
    expect((await a).status).toBe(200);
    expect((await b).status).toBe(200);
    expect(w.calls.filter((c) => c.op === 'newKey')).toHaveLength(1);
    // Whichever asked second changed the key to its own choice.
    expect(w.calls.filter((c) => c.op === 'changeCredit')).toHaveLength(1);
  });

  it('once something was sent, a send request can’t change the key’s choices (Codex review of 30b7f93)', async () => {
    const w = await world();
    expect(
      (await w.send('POST', `${w.path}/send`, { sendId: 'send-00000306', displayName: 'Ada', agreeCc0: true })).status,
    ).toBe(200);
    const again = { sendId: 'send-00000307', displayName: 'Ada', agreeCc0: true, credit: true, agreePublic: true };
    const second = createProduct(w.db, w.ctx, {
      category: 'rolling_stock',
      name: 'Box car',
      manufacturerId: w.product.manufacturerId,
      catalogNumber: '50005997',
    }).product;
    expect((await w.send('POST', `/products/${second.id}/catalog/send`, again)).status).toBe(200);
    expect(w.calls.filter((c) => c.op === 'changeCredit')).toEqual([]);
  });

  it('takes the catalog’s copy of the name when Settings looks (a rename whose answer was lost)', async () => {
    const w = await world();
    await w.send('POST', `${w.path}/send`, { sendId: 'send-00000305', displayName: 'Ada', agreeCc0: true });
    w.answerKey({ state: 'ok', reference: 'RTK-0000ABCD', displayName: 'Ada L', credit: true });
    const res = await w.app.request('/api/admin/catalog-key', { headers: { cookie: w.cookie } });
    expect(await body(res)).toMatchObject({ displayName: 'Ada L', state: 'ok' });
    expect((await body(w.send('GET', w.path))).submitterName).toBe('Ada L');
  });
});

describe('sending photos of your own items (§6.9)', () => {
  /** A product linked to the catalog, with one item that has a photo. */
  async function withPhoto() {
    const files = new FileStore(mkdtempSync(join(tmpdir(), 'railtally-catalog-photos-')));
    const w = await world({ files });
    // Linked the usual way: sent, then approved.
    await w.send('POST', `${w.path}/send`, { sendId: 'send-00000001', displayName: 'Ada', agreeCc0: true });
    w.answerStatus([
      {
        id: 'sub-1',
        status: 'approved',
        reviewNote: null,
        publishedId: published.id,
        publishedRevision: 1,
        published,
        corrected: {},
        waitingForListEntry: false,
        withdrawn: false,
      },
    ]);
    await w.send('POST', `${w.path}/check`);
    const item = createItem(w.db, w.ctx, { productId: w.product.id });
    const jpeg = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 40, g: 90, b: 60 } } })
      .jpeg()
      .toBuffer();
    const form = new FormData();
    form.set('file', new File([new Uint8Array(jpeg)], 'IMG_1.jpg'));
    form.set('target', 'item');
    form.set('targetId', item.id);
    const up = await w.app.request(`/api/collections/${w.collectionId}/attachments`, {
      method: 'POST',
      headers: { cookie: w.cookie, origin: 'http://localhost:8080' },
      body: form,
    });
    expect(up.status).toBe(201);
    const { attachment } = await body(up);
    return { w, attachmentId: attachment.id as string };
  }

  it('lists the item photos of a product that is in the catalog, and sends one only with the tick', async () => {
    const { w, attachmentId } = await withPhoto();
    const card = await body(w.send('GET', `${w.path}/photos`));
    expect(card.catalogId).toBe(published.id);
    expect(card.photos).toEqual([expect.objectContaining({ attachmentId, state: null, blocked: null })]);

    const noTick = await w.send('POST', `${w.path}/photos/send`, { sendId: 'photo-0000001', attachmentId });
    expect(noTick.status).toBe(400);
    expect((await body(noTick)).error).toBe('needs_consent');
    expect(w.calls.some((c) => c.op === 'sendPhoto')).toBe(false);

    const sent = await w.send('POST', `${w.path}/photos/send`, {
      sendId: 'photo-0000001',
      attachmentId,
      photoConsent: true,
    });
    expect(sent.status).toBe(200);
    expect((await body(sent)).photos[0]).toMatchObject({ attachmentId, state: 'pending', blocked: 'waiting' });
    expect(w.calls.at(-1)).toEqual({ op: 'sendPhoto', args: [KEY, published.id, 'photo-0000001', expect.any(Number)] });
    // The same photo can't be sent twice.
    const again = await w.send('POST', `${w.path}/photos/send`, {
      sendId: 'photo-0000002',
      attachmentId,
      photoConsent: true,
    });
    expect(again.status).toBe(400);
  });

  it('takes the catalog’s answer, and a rejected photo can be sent again', async () => {
    const { w, attachmentId } = await withPhoto();
    await w.send('POST', `${w.path}/photos/send`, { sendId: 'photo-0000001', attachmentId, photoConsent: true });
    w.answerPhoto({ status: 'rejected', note: 'Blurry.' });
    const checked = await body(w.send('POST', `${w.path}/photos/check`));
    expect(checked.photos[0]).toMatchObject({ state: 'rejected', note: 'Blurry.', blocked: null });
    const resent = await w.send('POST', `${w.path}/photos/send`, {
      sendId: 'photo-0000003',
      attachmentId,
      photoConsent: true,
    });
    expect(resent.status).toBe(200);
  });

  it('never offers a photo the catalog took down again', async () => {
    const { w, attachmentId } = await withPhoto();
    await w.send('POST', `${w.path}/photos/send`, { sendId: 'photo-0000001', attachmentId, photoConsent: true });
    w.answerPhoto({ status: 'removed', note: null });
    const checked = await body(w.send('POST', `${w.path}/photos/check`));
    expect(checked.photos[0]).toMatchObject({ state: 'removed', blocked: 'removed' });
    const again = await w.send('POST', `${w.path}/photos/send`, {
      sendId: 'photo-0000004',
      attachmentId,
      photoConsent: true,
    });
    expect(again.status).toBe(400);
  });

  it('offers nothing for a product that is not in the catalog, and never to an API token', async () => {
    const w = await world({ files: new FileStore(mkdtempSync(join(tmpdir(), 'railtally-catalog-photos-'))) });
    expect(await body(w.send('GET', `${w.path}/photos`))).toMatchObject({ catalogId: null, photos: [] });
    const token = createApiToken(w.db, {
      userId: w.userId,
      collectionId: w.collectionId,
      name: 'Claude',
      level: 'write',
      expiresInDays: null,
    }).token;
    const res = await w.app.request(`/api/collections/${w.collectionId}/products/${w.product.id}/catalog/photos/send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ sendId: 'photo-0000009', attachmentId: 'x', photoConsent: true }),
    });
    expect(res.status).toBe(403);
  });
});
