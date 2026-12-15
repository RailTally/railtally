// Sending a series checklist to the community catalog from its Series page (SR6b,
// docs/community-catalog.md §6.7).

import { createProduct, createReference, createSeriesEntry, linkSeriesProduct } from '@railtally/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { CatalogClient, SeriesSubmitAnswer } from '../src/catalog-client.ts';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const KEY = 'rtk_abcdefghijklmnopqrstuvwxyz012345';

function fakeCatalog() {
  const calls: { op: string; args: unknown[] }[] = [];
  let seriesAnswer: SeriesSubmitAnswer = { ok: true, id: 'ssub-1' };
  let statusAnswer: unknown[] = [];
  const never = async (): Promise<never> => {
    throw new Error('not used');
  };
  const client: CatalogClient = {
    search: never,
    get: never,
    lookup: never,
    async newKey(name) {
      calls.push({ op: 'newKey', args: [name] });
      return KEY;
    },
    submit: never,
    status: never,
    keyStatus: never,
    async submitSeries(key, input) {
      calls.push({ op: 'submitSeries', args: [key, input] });
      return seriesAnswer;
    },
    async seriesStatus(key, ids) {
      calls.push({ op: 'seriesStatus', args: [key, ids] });
      return statusAnswer;
    },
  };
  return {
    client,
    calls,
    answerSeries: (a: SeriesSubmitAnswer) => {
      seriesAnswer = a;
    },
    answerStatus: (a: unknown[]) => {
      statusAnswer = a;
    },
  };
}

async function world(opts: { makerKey?: string | null } = {}) {
  const fake = fakeCatalog();
  const t = await ownerApp({ catalog: fake.client });
  const ctx = { collectionId: t.collectionId, actor: { kind: 'user' as const, userId: t.userId } };
  const maker = createReference(t.db, ctx, 'manufacturer', { name: 'Test Atlas' });
  const makerKey = opts.makerKey === undefined ? 'mfr:test-atlas' : opts.makerKey;
  if (makerKey) t.db.$client.prepare('update manufacturers set global_key = ? where id = ?').run(makerKey, maker.id);
  const states = createReference(t.db, ctx, 'series', { name: 'State cars', manufacturerId: maker.id });
  const ohio = createSeriesEntry(t.db, ctx, states.id, { number: '14', label: 'Ohio' });
  const maine = createSeriesEntry(t.db, ctx, states.id, { number: '20', label: 'Maine' });
  const fromCatalog = createProduct(t.db, ctx, {
    category: 'rolling_stock',
    name: 'Ohio state car',
    manufacturerId: maker.id,
    catalogNumber: '101 00 140',
  }).product;
  t.db.$client
    .prepare("update products set source = 'community', community_id = 'cp-ohio' where id = ?")
    .run(fromCatalog.id);
  const mine = createProduct(t.db, ctx, {
    category: 'rolling_stock',
    name: 'Maine state car',
    manufacturerId: maker.id,
    catalogNumber: '101 00 200',
  }).product;
  linkSeriesProduct(t.db, ctx, ohio.id, fromCatalog.id);
  linkSeriesProduct(t.db, ctx, maine.id, mine.id);
  const admin = (payload: Record<string, boolean>) =>
    t.app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { origin: 'http://localhost:8080', cookie: t.cookie, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  await admin({ catalogLookup: true, catalogSubmit: true });
  return { ...t, ...fake, ctx, states, ohio, maine, path: `/series/${states.id}/catalog` };
}

const published = (w: Awaited<ReturnType<typeof world>>) => ({
  id: 'ssub-1',
  status: 'approved',
  reviewNote: 'Thanks',
  publishedId: 'cs-states',
  publishedRevision: 1,
  published: {
    id: 'cs-states',
    revision: 1,
    status: 'published',
    name: 'State cars',
    licence: 'CC0-1.0',
    credits: ['Ada'],
    entries: [
      {
        id: 'ce-1',
        position: w.ohio.position,
        number: '14',
        label: 'Ohio',
        kind: 'regular',
        note: null,
        productIds: ['cp-ohio'],
      },
      {
        id: 'ce-2',
        position: w.maine.position,
        number: '20',
        label: 'Maine (1997)',
        kind: 'regular',
        note: null,
        productIds: [],
      },
    ],
  },
  corrected: { 'place:1': true },
  withdrawn: false,
});

describe('sending a series', () => {
  it('previews what would go: only catalog cars are linked, the rest stay behind', async () => {
    const w = await world();
    const card = await body(w.send('GET', w.path));
    expect(card).toMatchObject({ state: 'none', submitOn: true, offers: [] });
    expect(card.preview.reasons).toEqual([]);
    expect(card.preview.send).toMatchObject({
      kind: 'create',
      manufacturerKey: 'mfr:test-atlas',
      name: 'State cars',
      entries: [
        { number: '14', label: 'Ohio', productIds: ['cp-ohio'] },
        { number: '20', label: 'Maine', productIds: [] },
      ],
    });
    expect(card.preview.unlinked).toEqual([expect.objectContaining({ place: '#20 Maine', name: 'Maine state car' })]);
  });

  it("can't be sent without a maker the catalog knows", async () => {
    const w = await world({ makerKey: null });
    const card = await body(w.send('GET', w.path));
    expect(card.preview.send).toBeNull();
    expect(card.preview.reasons[0].text).toContain('Test Atlas');
    const res = await w.send('POST', `${w.path}/send`, { sendId: 'send-00000001', displayName: 'Ada', agreeCc0: true });
    expect(res.status).toBe(409);
    expect(w.calls).toEqual([]);
  });

  it('first send asks for a name, then sends and waits; the answer links it and offers changes', async () => {
    const w = await world();
    const noName = await w.send('POST', `${w.path}/send`, { sendId: 'send-00000001' });
    expect(noName.status).toBe(400);
    expect((await body(noName)).error).toBe('needs_name');

    const sent = await w.send('POST', `${w.path}/send`, {
      sendId: 'send-00000001',
      sourceNote: 'From the 1997 flyer',
      displayName: 'Ada',
      agreeCc0: true,
    });
    expect(sent.status).toBe(200);
    const card = await body(sent);
    expect(card).toMatchObject({ state: 'submitted', submissionId: 'ssub-1', submitterName: 'Ada' });
    expect(JSON.stringify(card)).not.toContain(KEY);
    expect(w.calls.map((c) => c.op)).toEqual(['newKey', 'submitSeries']);
    expect(w.calls[1]?.args[1]).toMatchObject({ sendId: 'send-00000001', sourceNote: 'From the 1997 flyer' });

    // Sending again while it waits is refused.
    const again = await w.send('POST', `${w.path}/send`, { sendId: 'send-00000002' });
    expect(again.status).toBe(409);

    w.answerStatus([
      {
        ...published(w),
        status: 'pending',
        publishedId: null,
        publishedRevision: null,
        published: null,
        corrected: null,
      },
    ]);
    expect(await body(w.send('POST', `${w.path}/check`))).toMatchObject({ state: 'submitted' });

    w.answerStatus([published(w)]);
    const done = await body(w.send('POST', `${w.path}/check`));
    expect(done).toMatchObject({ state: 'approved', communityId: 'cs-states', reviewNote: 'Thanks', credit: 'Ada' });
    expect(done.offers).toEqual([
      expect.objectContaining({ key: `${w.maine.id}:label`, field: 'label', mine: 'Maine', catalog: 'Maine (1997)' }),
    ]);

    const applied = await body(w.send('POST', `${w.path}/offers`, { key: `${w.maine.id}:label`, choice: 'apply' }));
    expect(applied.offers).toEqual([]);
    const entries = await body(w.send('GET', `/series/${w.states.id}`));
    expect(JSON.stringify(entries)).toContain('Maine (1997)');
  });

  it("passes on the catalog's refusal and marks nothing", async () => {
    const w = await world();
    w.answerSeries({ ok: false, problems: [{ ref: null, message: "#14 Ohio: product cp-ohio isn't in the catalog" }] });
    const res = await w.send('POST', `${w.path}/send`, { sendId: 'send-00000001', displayName: 'Ada', agreeCc0: true });
    expect(res.status).toBe(422);
    expect((await body(res)).problems[0].message).toContain('cp-ohio');
    expect((await body(w.send('GET', w.path))).state).toBe('none');
  });

  it('a rejection keeps the note and can be sent again', async () => {
    const w = await world();
    await w.send('POST', `${w.path}/send`, { sendId: 'send-00000001', displayName: 'Ada', agreeCc0: true });
    w.answerStatus([
      {
        ...published(w),
        status: 'rejected',
        reviewNote: 'Needs a source',
        publishedId: null,
        publishedRevision: null,
        published: null,
        corrected: null,
      },
    ]);
    const card = await body(w.send('POST', `${w.path}/check`));
    expect(card).toMatchObject({ state: 'rejected', reviewNote: 'Needs a source' });
    expect(card.preview.send).not.toBeNull();
  });
});
