// Sending one product to the community catalog from its item page (D4 S4).

import {
  type CatalogProduct,
  createProduct,
  createReference,
  setInstallSetting,
  setProductContents,
  updateProduct,
} from '@railtally/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../src/auth/api-tokens.ts';
import { type CatalogClient, CatalogError, KeyRefusedError, type SubmitAnswer } from '../src/catalog-client.ts';
import { allowed } from '../src/demo-sandboxes.ts';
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
  let lookupGate: Promise<void> = Promise.resolve();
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
    async newKey(name) {
      calls.push({ op: 'newKey', args: [name] });
      await keyGate;
      return KEY;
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
    holdKey: (gate: Promise<void>) => {
      keyGate = gate;
    },
    holdLookup: (gate: Promise<void>) => {
      lookupGate = gate;
    },
  };
}

async function world(opts: { lookup?: boolean; submit?: boolean } = {}) {
  const fake = fakeCatalog();
  const t = await ownerApp({ catalog: fake.client });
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
    expect((await body(w.send('GET', '/settings'))).install.catalogSubmit).toBe(false);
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

    w.answerSubmit(new KeyRefusedError('blocked'));
    const blocked = await w.send('POST', `${w.path}/send`, { sendId: 'send-00000003' });
    expect(blocked.status).toBe(409);
    expect((await body(blocked)).error).toBe('key_refused');

    w.answerSubmit(new CatalogError('The community catalog could not be reached.'));
    expect((await w.send('POST', `${w.path}/send`, { sendId: 'send-00000004' })).status).toBe(502);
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
    for (const op of ['send', 'check', 'link'])
      expect(allowed('POST', `/api/collections/c1/products/p1/catalog/${op}`, 'c1')).toBe(false);
    expect(allowed('POST', '/api/collections/c1/products/p1/catalog/dismiss', 'c1')).toBe(true);
  });
});
