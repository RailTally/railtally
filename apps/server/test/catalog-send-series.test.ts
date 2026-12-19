// Sending a series checklist to the community catalog from its Series page (SR6b,
// docs/community-catalog.md §6.7).

import {
  applySeriesUpdate,
  createProduct,
  createReference,
  createSeriesEntry,
  deleteSeriesEntry,
  linkSeriesProduct,
  listSeriesEntries,
  mergeReference,
  restoreSeriesEntry,
  seriesCorrections,
  seriesOffers,
  setInstallSetting,
  useCatalogProduct,
} from '@railtally/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { CatalogClient, SeriesSubmitAnswer } from '../src/catalog-client.ts';
import { allowed } from '../src/demo-sandboxes.ts';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const KEY = 'rtk_abcdefghijklmnopqrstuvwxyz012345';

function fakeCatalog() {
  const calls: { op: string; args: unknown[] }[] = [];
  let seriesAnswer: SeriesSubmitAnswer = { ok: true, id: 'ssub-1' };
  let statusAnswer: unknown[] | Error = [];
  let productStatus: unknown[] | Error = [];
  const catalogSeries = new Map<string, unknown>();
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
    async status(key, ids) {
      calls.push({ op: 'status', args: [key, ids] });
      if (productStatus instanceof Error) throw productStatus;
      return productStatus.filter((a) => ids.includes((a as { id: string }).id));
    },
    keyStatus: never,
    sendPhoto: never,
    photoStatus: never,
    checkName: never,
    changeCredit: never,
    async submitSeries(key, input) {
      calls.push({ op: 'submitSeries', args: [key, input] });
      return seriesAnswer;
    },
    async searchSeries(input) {
      calls.push({ op: 'searchSeries', args: [input] });
      return [...catalogSeries.values()];
    },
    async getSeries(id) {
      calls.push({ op: 'getSeries', args: [id] });
      return catalogSeries.get(id) ?? null;
    },
    async barcodePrefixes() {
      return [];
    },
    async seriesStatus(key, ids) {
      calls.push({ op: 'seriesStatus', args: [key, ids] });
      if (statusAnswer instanceof Error) throw statusAnswer;
      return statusAnswer;
    },
  };
  return {
    client,
    calls,
    answerSeries: (a: SeriesSubmitAnswer) => {
      seriesAnswer = a;
    },
    answerStatus: (a: unknown[] | Error) => {
      statusAnswer = a;
    },
    answerProductStatus: (a: unknown[] | Error) => {
      productStatus = a;
    },
    publish: (s: { id: string; [key: string]: unknown }) => {
      catalogSeries.set(s.id, s);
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
  return { ...t, ...fake, ctx, states, ohio, maine, mine, path: `/series/${states.id}/catalog` };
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

  it('a car sent on its own and approved since goes with its place once the series checks', async () => {
    const w = await world();
    // The Maine car was sent from the products page and approved in the catalog, but RailTally
    // hasn't asked for the answer yet.
    setInstallSetting(w.db, 'catalog.submitter', { key: KEY, displayName: 'Ada' });
    w.db.$client
      .prepare("update products set catalog_send_state = 'submitted', catalog_submission_id = 'sub-maine' where id = ?")
      .run(w.mine.id);
    const before = await body(w.send('GET', w.path));
    expect(before.preview.unlinked).toEqual([expect.objectContaining({ name: 'Maine state car', waiting: true })]);
    expect(before.preview.send.entries[1].productIds).toEqual([]);

    w.answerProductStatus([
      {
        id: 'sub-maine',
        status: 'approved',
        reviewNote: null,
        publishedId: 'cp-maine',
        publishedRevision: 1,
        published: {
          id: 'cp-maine',
          revision: 1,
          category: 'rolling_stock',
          manufacturerKey: 'mfr:test-atlas',
          productLineKey: null,
          catalogNumber: '101 00 200',
          scaleKey: null,
          name: 'Maine state car',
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
        },
        corrected: null,
        waitingForListEntry: false,
        withdrawn: false,
      },
    ]);
    const after = await body(w.send('POST', `${w.path}/check`));
    expect(w.calls).toEqual([{ op: 'status', args: [KEY, ['sub-maine']] }]);
    expect(after.preview.unlinked).toEqual([]);
    expect(after.preview.send.entries.map((e: { productIds: string[] }) => e.productIds)).toEqual([
      ['cp-ohio'],
      ['cp-maine'],
    ]);
  });

  it("takes in the series' own answer even when asking about its cars fails", async () => {
    const w = await world();
    const sent = await w.send('POST', `${w.path}/send`, {
      sendId: 'send-00000001',
      displayName: 'Ada',
      agreeCc0: true,
    });
    expect(sent.status).toBe(200);
    w.db.$client
      .prepare("update products set catalog_send_state = 'submitted', catalog_submission_id = 'sub-maine' where id = ?")
      .run(w.mine.id);
    w.answerStatus([
      {
        ...published(w),
        status: 'rejected',
        reviewNote: 'Needs the maker list',
        publishedId: null,
        publishedRevision: null,
        published: null,
        corrected: null,
      },
    ]);
    w.answerProductStatus(new Error('catalog down'));
    const res = await w.send('POST', `${w.path}/check`);
    expect(res.status).not.toBe(200);
    expect(w.calls.map((c) => c.op).slice(-2)).toEqual(['seriesStatus', 'status']);
    const card = await body(w.send('GET', w.path));
    expect(card.state).toBe('rejected');
  });

  it("links its approved cars even when asking for the series' own answer fails", async () => {
    const w = await world();
    const sent = await w.send('POST', `${w.path}/send`, {
      sendId: 'send-00000001',
      displayName: 'Ada',
      agreeCc0: true,
    });
    expect(sent.status).toBe(200);
    w.db.$client
      .prepare("update products set catalog_send_state = 'submitted', catalog_submission_id = 'sub-maine' where id = ?")
      .run(w.mine.id);
    w.answerStatus(new Error('catalog down'));
    w.answerProductStatus([
      {
        id: 'sub-maine',
        status: 'rejected',
        reviewNote: 'Needs a product number',
        publishedId: null,
        publishedRevision: null,
        published: null,
        corrected: null,
        waitingForListEntry: false,
        withdrawn: false,
      },
    ]);
    const res = await w.send('POST', `${w.path}/check`);
    expect(res.status).not.toBe(200);
    expect(w.calls.map((c) => c.op).slice(-2)).toEqual(['seriesStatus', 'status']);
    const card = await body(w.send('GET', w.path));
    expect(card.state).toBe('submitted');
    // The car's answer was still taken in: it no longer waits.
    expect(card.preview.unlinked).toEqual([expect.objectContaining({ name: 'Maine state car', waiting: false })]);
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

  it('sends 14 and 14A at positions of their own, so each links to its own catalog place', async () => {
    const w = await world();
    const ohioA = createSeriesEntry(w.db, w.ctx, w.states.id, { number: '14A', label: 'Ohio (second run)' });
    expect(ohioA.position).toBe(w.ohio.position);
    await w.send('POST', `${w.path}/send`, { sendId: 'send-00000001', displayName: 'Ada', agreeCc0: true });
    const sent = w.calls.find((c) => c.op === 'submitSeries')?.args[1] as {
      entries: { number: string; position: number }[];
    };
    const positions = sent.entries.map((e) => e.position);
    expect(new Set(positions).size).toBe(positions.length);
    const answer = published(w);
    answer.published.entries = sent.entries.map((e, i) => ({
      id: `ce-${i + 1}`,
      position: e.position,
      number: e.number,
      label: e.number === '14A' ? 'Ohio (second run)' : e.number === '14' ? 'Ohio' : 'Maine',
      kind: 'regular',
      note: null,
      productIds: [],
    }));
    w.answerStatus([answer]);
    await w.send('POST', `${w.path}/check`);
    const links = new Map(
      listSeriesEntries(w.db, w.collectionId, w.states.id).map((e) => [e.number, e.communityEntryId]),
    );
    const byNumber = new Map(sent.entries.map((e, i) => [e.number, `ce-${i + 1}`]));
    expect(links.get('14')).toBe(byNumber.get('14'));
    expect(links.get('14A')).toBe(byNumber.get('14A'));
    expect(links.get('14')).not.toBe(links.get('14A'));
  });

  it('keeps positions within the catalog limit when places share the top one', async () => {
    const w = await world();
    createSeriesEntry(w.db, w.ctx, w.states.id, { number: '2000000', label: 'Far one' });
    createSeriesEntry(w.db, w.ctx, w.states.id, { number: '2000000A', label: 'Far two' });
    const card = await body(w.send('GET', w.path));
    const positions = card.preview.send.entries.map((e: { position: number }) => e.position);
    expect(new Set(positions).size).toBe(positions.length);
    expect(Math.max(...positions)).toBeLessThanOrEqual(1_000_000);
    expect(card.preview.send.entries.map((e: { number: string }) => e.number)).toEqual([
      '14',
      '20',
      '2000000',
      '2000000A',
    ]);
  });

  it("lists each place's note before sending, since it goes with the place", async () => {
    const w = await world();
    createSeriesEntry(w.db, w.ctx, w.states.id, { number: '99', label: 'Club car', kind: 'special', note: 'NCS only' });
    const card = await body(w.send('GET', w.path));
    expect(card.preview.send.entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ number: '99', note: 'NCS only' })]),
    );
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

const car = (id: string, name: string, catalogNumber: string) => ({
  id,
  revision: 1,
  category: 'rolling_stock' as const,
  manufacturerKey: 'mfr:test-atlas',
  productLineKey: null,
  catalogNumber,
  scaleKey: null,
  name,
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
  licence: 'CC0-1.0' as const,
  credit: null,
});

const presidents = {
  id: 'cs-pres',
  revision: 3,
  status: 'published',
  replacedBy: null,
  manufacturerKey: 'mfr:test-atlas',
  name: 'President cars',
  description: 'One car per president.',
  source: 'community',
  licence: 'CC0-1.0',
  credits: [],
  entries: [
    {
      id: 'ce-1',
      position: 1000,
      number: '1',
      label: 'Washington',
      kind: 'regular',
      note: null,
      productIds: ['cp-wash'],
    },
    { id: 'ce-2', position: 2000, number: '2', label: 'Adams', kind: 'regular', note: null, productIds: ['cp-adams'] },
    {
      id: 'ce-3',
      position: 3000,
      number: null,
      label: 'White House',
      kind: 'special',
      note: 'Members only',
      productIds: [],
    },
  ],
  removedEntryIds: [],
};

describe('copying a series from the catalog (SR6c)', () => {
  it('finds it, copies its places, links the cars you have, and places a car copied later', async () => {
    const w = await world();
    useCatalogProduct(w.db, w.ctx, car('cp-wash', 'Washington car', '200 00 010'));
    w.publish(presidents);

    const short = await w.send('GET', '/series-catalog?q=p');
    expect(short.status).toBe(400);
    const found = await body(w.send('GET', '/series-catalog?q=president'));
    expect(found.results).toEqual([
      {
        series: expect.objectContaining({ id: 'cs-pres', name: 'President cars', places: 3, specials: 1 }),
        here: { copiedAs: null, sameNameAs: null, carsHere: 1 },
      },
    ]);

    const copied = await w.send('POST', '/series-catalog/cs-pres/copy');
    expect(copied.status).toBe(200);
    const { seriesId } = await body(copied);
    const detail = await body(w.send('GET', `/series/${seriesId}`));
    expect(detail.series).toMatchObject({ name: 'President cars', origin: 'community', communityId: 'cs-pres' });
    expect(detail.entries.map((e: { entry: { label: string }; state: string }) => [e.entry.label, e.state])).toEqual([
      ['Washington', 'missing'],
      ['Adams', 'missing'],
      ['White House', 'missing'],
    ]);
    const entries = listSeriesEntries(w.db, w.collectionId, seriesId);
    expect(entries.map((e) => [e.communityEntryId, e.productIds.length])).toEqual([
      ['ce-1', 1],
      ['ce-2', 0],
      ['ce-3', 0],
    ]);
    expect(entries[2]).toMatchObject({ kind: 'special', note: 'Members only' });

    // The car copied later goes into its place by itself.
    const adams = useCatalogProduct(w.db, w.ctx, car('cp-adams', 'Adams car', '200 00 020'));
    expect(listSeriesEntries(w.db, w.collectionId, seriesId)[1]?.productIds).toEqual([adams.id]);

    // The card: linked, nothing to send.
    const card = await body(w.send('GET', `/series/${seriesId}/catalog`));
    expect(card).toMatchObject({ communityId: 'cs-pres', offers: [] });
    expect(card.preview.send).toBeNull();

    // Found again, it says you have it; copying twice is refused.
    const again = await body(w.send('GET', '/series-catalog?q=president'));
    expect(again.results[0].here).toMatchObject({ copiedAs: seriesId });
    expect((await w.send('POST', '/series-catalog/cs-pres/copy')).status).toBe(409);
    expect((await w.send('POST', '/series-catalog/cs-gone/copy')).status).toBe(404);
  });

  it('links a series you already have: matches by number, adds the rest, offers the differences', async () => {
    const w = await world();
    useCatalogProduct(w.db, w.ctx, car('cp-adams', 'Adams car', '200 00 020'));
    const mine = createReference(w.db, w.ctx, 'series', { name: 'President cars' });
    const one = createSeriesEntry(w.db, w.ctx, mine.id, { number: '1', label: 'George Washington' });
    createSeriesEntry(w.db, w.ctx, mine.id, { number: '9', label: 'Harrison' });
    w.publish(presidents);

    const found = await body(w.send('GET', '/series-catalog?q=president'));
    expect(found.results[0].here).toMatchObject({ copiedAs: null, sameNameAs: mine.id });
    expect((await w.send('POST', '/series-catalog/cs-pres/copy')).status).toBe(409);

    const linked = await w.send('POST', `/series/${mine.id}/catalog/link`, { catalogId: 'cs-pres' });
    expect(linked.status).toBe(200);
    const card = await body(linked);
    expect(card).toMatchObject({ communityId: 'cs-pres' });
    expect(card.offers).toEqual([
      expect.objectContaining({ key: `${one.id}:label`, mine: 'George Washington', catalog: 'Washington' }),
    ]);
    const entries = listSeriesEntries(w.db, w.collectionId, mine.id);
    expect(entries.map((e) => [e.number, e.label, e.communityEntryId, e.productIds.length])).toEqual(
      expect.arrayContaining([
        ['1', 'George Washington', 'ce-1', 0],
        ['2', 'Adams', 'ce-2', 1],
        ['9', 'Harrison', null, 0],
        [null, 'White House', 'ce-3', 0],
      ]),
    );
    const keep = await body(
      w.send('POST', `/series/${mine.id}/catalog/offers`, { key: `${one.id}:label`, choice: 'keep' }),
    );
    expect(keep.offers).toEqual([]);
    expect((await w.send('POST', `/series/${mine.id}/catalog/link`, { catalogId: 'cs-pres' })).status).toBe(400);
  });

  it("won't merge a copied series into one of your own", async () => {
    const w = await world();
    w.publish(presidents);
    const { seriesId } = await body(w.send('POST', '/series-catalog/cs-pres/copy'));
    const mine = createReference(w.db, w.ctx, 'series', { name: 'Presidents (mine)' });
    expect(() => mergeReference(w.db, w.ctx, 'series', seriesId, mine.id)).toThrow(/came from the community catalog/);
    // The other way round is fine: the copy keeps its link.
    mergeReference(w.db, w.ctx, 'series', mine.id, seriesId);
  });
});

describe('updates and corrections for a linked series (SR6d)', () => {
  it('offers what the catalog changed, suggests what you changed, and takes the approval', async () => {
    const w = await world();
    useCatalogProduct(w.db, w.ctx, car('cp-wash', 'Washington car', '200 00 010'));
    useCatalogProduct(w.db, w.ctx, car('cp-jeff', 'Jefferson car', '200 00 030'));
    w.publish(presidents);
    const { seriesId } = await body(w.send('POST', '/series-catalog/cs-pres/copy'));
    const path = `/series/${seriesId}/catalog`;
    const [wash, adams, house] = listSeriesEntries(w.db, w.collectionId, seriesId);
    if (!wash || !adams || !house) throw new Error('places');

    // Nothing new yet.
    expect((await body(w.send('POST', `${path}/updates`))).update).toEqual({ outcome: 'current', offers: 0 });

    // You rename Washington; the catalog adds a note to it, renames Adams, drops the White House
    // and adds Jefferson.
    await w.send('PATCH', `/series-entries/${wash.id}`, { label: 'George Washington', version: wash.version });
    const [e1, e2] = presidents.entries;
    if (!e1 || !e2) throw new Error('entries');
    w.publish({
      ...presidents,
      revision: 4,
      entries: [
        { ...e1, note: 'First car' },
        { ...e2, label: 'John Adams' },
        {
          id: 'ce-4',
          position: 4000,
          number: '3',
          label: 'Jefferson',
          kind: 'regular',
          note: null,
          productIds: ['cp-jeff'],
        },
      ],
      removedEntryIds: ['ce-3'],
    });
    const updated = await body(w.send('POST', `${path}/updates`));
    expect(updated.update).toEqual({ outcome: 'updated', offers: 4 });
    expect(updated.offers.map((o: { key: string }) => o.key).sort()).toEqual(
      [`${wash.id}:note`, `${adams.id}:label`, `remove:${house.id}`, 'add:ce-4'].sort(),
    );
    // Your rename isn't offered back (the catalog didn't change it); it's a correction.
    expect(updated.corrections.map((c: { key: string }) => c.key)).toEqual([`${wash.id}:label`]);

    await w.send('POST', `${path}/offers`, { key: 'add:ce-4', choice: 'apply' });
    await w.send('POST', `${path}/offers`, { key: `${adams.id}:label`, choice: 'apply' });
    await w.send('POST', `${path}/offers`, { key: `${wash.id}:note`, choice: 'apply' });
    const kept = await body(w.send('POST', `${path}/offers`, { key: `remove:${house.id}`, choice: 'keep' }));
    expect(kept.offers).toEqual([]);
    const places = listSeriesEntries(w.db, w.collectionId, seriesId).filter((e) => e.deletedAt === null);
    expect(places.map((e) => [e.number, e.label, e.productIds.length])).toEqual(
      expect.arrayContaining([
        ['2', 'John Adams', 0],
        ['3', 'Jefferson', 1],
      ]),
    );

    // A new place of yours, and a correction you'd rather not send.
    const madison = createSeriesEntry(w.db, w.ctx, seriesId, { number: '4', label: 'Madison' });
    const card = await body(w.send('GET', path));
    expect(card.corrections.map((c: { key: string }) => c.key).sort()).toEqual(
      [`${wash.id}:label`, `new:${madison.id}`].sort(),
    );

    const sent = await w.send('POST', `${path}/corrections`, {
      keys: [`${wash.id}:label`, `new:${madison.id}`],
      sendId: 'send-00000009',
      sourceNote: 'Maker flyer',
      displayName: 'Ada',
      agreeCc0: true,
    });
    expect(sent.status).toBe(200);
    expect(await body(sent)).toMatchObject({ state: 'submitted', corrections: [] });
    const submitted = w.calls.filter((c) => c.op === 'submitSeries').pop()?.args[1];
    expect(submitted).toMatchObject({
      kind: 'update',
      seriesId: 'cs-pres',
      baseRevision: 4,
      sendId: 'send-00000009',
      remove: [],
      entries: [
        { number: '4', label: 'Madison', productIds: [] },
        { entryId: 'ce-1', label: 'George Washington', note: 'First car', productIds: ['cp-wash'] },
      ],
    });

    // Approved, with the reviewer's own change to Madison offered back.
    w.answerStatus([
      {
        id: 'ssub-1',
        status: 'approved',
        reviewNote: null,
        publishedId: 'cs-pres',
        publishedRevision: 5,
        published: {
          ...presidents,
          revision: 5,
          entries: [
            { ...e1, label: 'George Washington', note: 'First car' },
            { ...e2, label: 'John Adams' },
            {
              id: 'ce-4',
              position: 4000,
              number: '3',
              label: 'Jefferson',
              kind: 'regular',
              note: null,
              productIds: ['cp-jeff'],
            },
            {
              id: 'ce-5',
              position: 5000,
              number: '4',
              label: 'James Madison',
              kind: 'regular',
              note: null,
              productIds: [],
            },
          ],
        },
        corrected: { 'place:0': true },
        withdrawn: false,
      },
    ]);
    const done = await body(w.send('POST', `${path}/check`));
    expect(done).toMatchObject({ state: 'approved', corrections: [] });
    expect(done.offers).toEqual([expect.objectContaining({ key: `${madison.id}:label`, catalog: 'James Madison' })]);
    expect(listSeriesEntries(w.db, w.collectionId, seriesId).find((e) => e.id === madison.id)?.communityEntryId).toBe(
      'ce-5',
    );
  });

  it('a correction approved keeps offers still waiting for Apply / Keep mine', async () => {
    const w = await world();
    w.publish(presidents);
    const { seriesId } = await body(w.send('POST', '/series-catalog/cs-pres/copy'));
    const path = `/series/${seriesId}/catalog`;
    const [wash, adams] = listSeriesEntries(w.db, w.collectionId, seriesId);
    if (!wash || !adams) throw new Error('places');
    const [e1, e2, e3] = presidents.entries;
    if (!e1 || !e2 || !e3) throw new Error('entries');
    const jefferson = {
      id: 'ce-4',
      position: 4000,
      number: '3',
      label: 'Jefferson',
      kind: 'regular',
      note: null,
      productIds: [],
    };
    // The catalog adds Jefferson and renames Adams; neither is answered yet.
    w.publish({ ...presidents, revision: 4, entries: [e1, { ...e2, label: 'John Adams' }, e3, jefferson] });
    const updated = await body(w.send('POST', `${path}/updates`));
    expect(updated.offers.map((o: { key: string }) => o.key).sort()).toEqual(['add:ce-4', `${adams.id}:label`].sort());

    // Meanwhile an unrelated correction goes and is approved.
    await w.send('PATCH', `/series-entries/${wash.id}`, { label: 'George Washington', version: wash.version });
    const sent = await w.send('POST', `${path}/corrections`, {
      keys: [`${wash.id}:label`],
      sendId: 'send-00000011',
      displayName: 'Ada',
      agreeCc0: true,
    });
    expect(sent.status).toBe(200);
    w.answerStatus([
      {
        id: 'ssub-1',
        status: 'approved',
        reviewNote: null,
        publishedId: 'cs-pres',
        publishedRevision: 5,
        published: {
          ...presidents,
          revision: 5,
          entries: [{ ...e1, label: 'George Washington' }, { ...e2, label: 'John Adams' }, e3, jefferson],
        },
        corrected: null,
        withdrawn: false,
      },
    ]);
    const done = await body(w.send('POST', `${path}/check`));
    expect(done.offers.map((o: { key: string }) => o.key).sort()).toEqual(['add:ce-4', `${adams.id}:label`].sort());
  });

  it("Don't suggest hides a correction until shown again", async () => {
    const w = await world();
    w.publish(presidents);
    const { seriesId } = await body(w.send('POST', '/series-catalog/cs-pres/copy'));
    const path = `/series/${seriesId}/catalog`;
    const extra = createSeriesEntry(w.db, w.ctx, seriesId, { number: '40', label: 'Mine only' });
    const hidden = await body(w.send('POST', `${path}/corrections/dismiss`, { key: `new:${extra.id}` }));
    expect(hidden).toMatchObject({ corrections: [], dismissed: 1 });
    const none = await w.send('POST', `${path}/corrections`, { keys: [`new:${extra.id}`], sendId: 'send-00000010' });
    expect(none.status).toBe(400);
    const back = await body(w.send('POST', `${path}/corrections/show-again`));
    expect(back).toMatchObject({ dismissed: 0, corrections: [expect.objectContaining({ key: `new:${extra.id}` })] });
  });
});

describe('linked series: review fixes (Antigravity X1-X5)', () => {
  it('check for updates leaves a new catalog car where it is when it sits in a trashed place', async () => {
    const w = await world();
    const jeff = useCatalogProduct(w.db, w.ctx, car('cp-jeff', 'Jefferson car', '200 00 030'));
    w.publish(presidents);
    const { seriesId } = await body(w.send('POST', '/series-catalog/cs-pres/copy'));
    const mine = createSeriesEntry(w.db, w.ctx, seriesId, { number: '40', label: 'Mine only' });
    linkSeriesProduct(w.db, w.ctx, mine.id, jeff.id);
    deleteSeriesEntry(w.db, w.ctx, mine.id);
    const [e1, e2, e3] = presidents.entries;
    if (!e1 || !e2 || !e3) throw new Error('entries');
    w.publish({ ...presidents, revision: 4, entries: [e1, { ...e2, productIds: ['cp-adams', 'cp-jeff'] }, e3] });
    const res = await w.send('POST', `/series/${seriesId}/catalog/updates`);
    expect(res.status).toBe(200);
    expect((await body(res)).update).toMatchObject({ outcome: 'updated' });
    const all = listSeriesEntries(w.db, w.collectionId, seriesId, { includeTrashed: true });
    expect(all.find((e) => e.id === mine.id)?.productIds).toEqual([jeff.id]);
    expect(all.find((e) => e.communityEntryId === 'ce-2')?.productIds).toEqual([]);
  });

  it('a catalog place you put in the trash is offered as a removal to suggest', async () => {
    const w = await world();
    w.publish(presidents);
    const { seriesId } = await body(w.send('POST', '/series-catalog/cs-pres/copy'));
    const house = listSeriesEntries(w.db, w.collectionId, seriesId).find((e) => e.communityEntryId === 'ce-3');
    if (!house) throw new Error('house');
    deleteSeriesEntry(w.db, w.ctx, house.id);
    expect(seriesCorrections(w.db, w.collectionId, seriesId).corrections).toEqual([
      expect.objectContaining({ key: 'remove:ce-3', kind: 'remove', place: 'White House' }),
    ]);
  });

  it('after the catalog merges the series, a place the other one lacks is offered for removal', async () => {
    const w = await world();
    w.publish(presidents);
    const { seriesId } = await body(w.send('POST', '/series-catalog/cs-pres/copy'));
    const house = listSeriesEntries(w.db, w.collectionId, seriesId).find((e) => e.communityEntryId === 'ce-3');
    if (!house) throw new Error('house');
    const [e1, e2] = presidents.entries;
    if (!e1 || !e2) throw new Error('entries');
    const merged = {
      ...presidents,
      id: 'cs-merged',
      revision: 1,
      entries: [
        { ...e1, id: 'cm-1' },
        { ...e2, id: 'cm-2' },
      ],
    };
    expect(applySeriesUpdate(w.db, w.ctx, seriesId, merged)).toMatchObject({ outcome: 'updated' });
    expect(seriesOffers(w.db, w.collectionId, seriesId).map((o) => o.key)).toEqual([`remove:${house.id}`]);
    // Waiting for Apply / Keep mine, it isn't suggested back as a new place.
    expect(seriesCorrections(w.db, w.collectionId, seriesId).corrections).toEqual([]);
  });

  it("linking refuses while a send waits for review, and clears an old rejection's state", async () => {
    const w = await world();
    w.publish(presidents);
    await w.send('POST', `${w.path}/send`, { sendId: 'send-00000001', displayName: 'Ada', agreeCc0: true });
    const waiting = await w.send('POST', `${w.path}/link`, { catalogId: 'cs-pres' });
    expect(waiting.status).toBe(400);
    w.answerStatus([
      {
        ...published(w),
        status: 'rejected',
        reviewNote: 'Already in the catalog',
        publishedId: null,
        publishedRevision: null,
        published: null,
        corrected: null,
      },
    ]);
    await w.send('POST', `${w.path}/check`);
    const linked = await w.send('POST', `${w.path}/link`, { catalogId: 'cs-pres' });
    expect(linked.status).toBe(200);
    expect(await body(linked)).toMatchObject({
      state: 'none',
      reviewNote: null,
      submissionId: null,
      communityId: 'cs-pres',
    });
  });

  it('a new place is linked after approval even when the reviewer changed its number and name', async () => {
    const w = await world();
    w.publish(presidents);
    const { seriesId } = await body(w.send('POST', '/series-catalog/cs-pres/copy'));
    const path = `/series/${seriesId}/catalog`;
    const madison = createSeriesEntry(w.db, w.ctx, seriesId, { number: '4', label: 'Madison' });
    const sent = await w.send('POST', `${path}/corrections`, {
      keys: [`new:${madison.id}`],
      sendId: 'send-00000012',
      displayName: 'Ada',
      agreeCc0: true,
    });
    expect(sent.status).toBe(200);
    const submitted = w.calls.filter((c) => c.op === 'submitSeries').pop()?.args[1];
    expect(submitted).toMatchObject({ entries: [{ position: 3001, number: '4', label: 'Madison' }] });
    w.answerStatus([
      {
        id: 'ssub-1',
        status: 'approved',
        reviewNote: null,
        publishedId: 'cs-pres',
        publishedRevision: 4,
        published: {
          ...presidents,
          revision: 4,
          entries: [
            ...presidents.entries,
            {
              id: 'ce-5',
              position: 3001,
              number: '4A',
              label: 'James Madison',
              kind: 'regular',
              note: null,
              productIds: [],
            },
          ],
        },
        corrected: { 'place:0': true },
        withdrawn: false,
      },
    ]);
    await w.send('POST', `${path}/check`);
    expect(listSeriesEntries(w.db, w.collectionId, seriesId).find((e) => e.id === madison.id)?.communityEntryId).toBe(
      'ce-5',
    );
  });
});

describe('a new place trashed while its correction waits (Codex Y3)', () => {
  it('is still linked to the catalog place on approval, and restoring it brings it back linked', async () => {
    const w = await world();
    w.publish(presidents);
    const { seriesId } = await body(w.send('POST', '/series-catalog/cs-pres/copy'));
    const path = `/series/${seriesId}/catalog`;
    const madison = createSeriesEntry(w.db, w.ctx, seriesId, { number: '4', label: 'Madison' });
    const sent = await w.send('POST', `${path}/corrections`, {
      keys: [`new:${madison.id}`],
      sendId: 'send-00000013',
      displayName: 'Ada',
      agreeCc0: true,
    });
    expect(sent.status).toBe(200);
    deleteSeriesEntry(w.db, w.ctx, madison.id);
    const place = {
      id: 'ce-5',
      position: 3001,
      number: '4',
      label: 'Madison',
      kind: 'regular',
      note: null,
      productIds: [],
    };
    w.answerStatus([
      {
        id: 'ssub-1',
        status: 'approved',
        reviewNote: null,
        publishedId: 'cs-pres',
        publishedRevision: 4,
        published: { ...presidents, revision: 4, entries: [...presidents.entries, place] },
        corrected: null,
        withdrawn: false,
      },
    ]);
    await w.send('POST', `${path}/check`);
    // While trashed, it's a removal you could suggest.
    expect(seriesCorrections(w.db, w.collectionId, seriesId).corrections.map((c) => c.key)).toEqual(['remove:ce-5']);
    restoreSeriesEntry(w.db, w.ctx, madison.id);
    expect(listSeriesEntries(w.db, w.collectionId, seriesId).find((e) => e.id === madison.id)?.communityEntryId).toBe(
      'ce-5',
    );
    expect(seriesCorrections(w.db, w.collectionId, seriesId).corrections).toEqual([]);
  });
});

describe('demo visitors (Antigravity X15)', () => {
  it('never reach the catalog from a series', () => {
    for (const op of ['send', 'check', 'link', 'updates', 'corrections'])
      expect([op, allowed('POST', `/api/collections/c1/series/s1/catalog/${op}`, 'c1')]).toEqual([op, false]);
    expect(allowed('POST', '/api/collections/c1/series-catalog/cs-1/copy', 'c1')).toBe(false);
    // Searching the catalog asks it too (Codex Y4): series and products alike.
    expect(allowed('GET', '/api/collections/c1/series-catalog', 'c1')).toBe(false);
    expect(allowed('GET', '/api/collections/c1/catalog/search', 'c1')).toBe(false);
    expect(allowed('GET', '/api/collections/c1/series/s1/catalog', 'c1')).toBe(true);
    // Answering an offer or hiding a correction stays on the demo server.
    expect(allowed('POST', '/api/collections/c1/series/s1/catalog/offers', 'c1')).toBe(true);
    expect(allowed('POST', '/api/collections/c1/series/s1/catalog/corrections/dismiss', 'c1')).toBe(true);
  });
});
