// Linking products to the community catalog and Apply / Keep mine (docs/community-catalog.md
// §6.2, D4 S4, 2026-12-12).

import { afterEach, describe, expect, it } from 'vitest';
import {
  answerCatalogOffer,
  buildCatalogSubmission,
  type CatalogProduct,
  catalogCard,
  createProduct,
  createReference,
  getProduct,
  linkToCatalogProduct,
  linkToLookupMatch,
  markSentToCatalog,
  recordLookupForVersion,
  recordSubmissionStatus,
  setProductContents,
  updateProduct,
  waitingSubmissions,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const TABLE = { manufacturer: 'manufacturers', road_name: 'road_names', paint_scheme: 'reference_values' } as const;

function world() {
  const s = setup();
  const { db, ctx } = s;
  const keyed = (kind: keyof typeof TABLE, input: Record<string, unknown>, globalKey: string | null) => {
    const row = createReference(db, ctx, kind, input);
    if (globalKey) db.$client.prepare(`update ${TABLE[kind]} set global_key = ? where id = ?`).run(globalKey, row.id);
    return row;
  };
  const atlas = keyed('manufacturer', { name: 'Atlas' }, 'mfr:atlas');
  const cn = keyed('road_name', { name: 'Canadian National', reportingMark: 'CN', kind: 'class1' }, 'road:cn');
  const product = (input: Record<string, unknown> = {}) =>
    createProduct(db, ctx, {
      category: 'rolling_stock',
      name: 'Covered hopper',
      manufacturerId: atlas.id,
      catalogNumber: '50005840',
      factoryRoadNameId: cn.id,
      factoryRoadNumber: '378211',
      ...input,
    }).product;
  return { ...s, atlas, cn, keyed, product };
}

const catalogHopper = (extra: Partial<CatalogProduct> = {}): CatalogProduct => ({
  id: '01a22ce3-0000-7000-8000-000000000001',
  revision: 3,
  category: 'rolling_stock',
  manufacturerKey: 'mfr:atlas',
  productLineKey: null,
  catalogNumber: '50005840',
  scaleKey: null,
  name: 'Covered hopper',
  roadNameKey: 'road:cn',
  roadNumber: '378211',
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
  ...extra,
});

describe('Link to the catalog’s copy', () => {
  it('links the product, keeps every fact that differs as mine, and offers each once', () => {
    const { db, ctx, collectionId, product } = world();
    const p = product({ name: 'Hopper', factoryRoadNumber: '378212' });
    linkToCatalogProduct(db, ctx, p.id, catalogHopper({ licence: 'CC-BY-4.0', credit: 'Data from Atlas' }));
    const linked = getProduct(db, collectionId, p.id);
    expect(linked).toMatchObject({
      source: 'community',
      communityId: catalogHopper().id,
      communityRevision: 3,
      communityLicence: 'CC-BY-4.0',
      communityCredit: 'Data from Atlas',
      localOverrides: ['name', 'roadNumber'],
    });
    const card = catalogCard(db, collectionId, p.id);
    expect(card.offers).toEqual([
      { field: 'name', mine: 'Hopper', catalog: 'Covered hopper' },
      { field: 'roadNumber', mine: '378212', catalog: '378211' },
    ]);

    // Use the catalog's name: the value changes and the override goes.
    answerCatalogOffer(db, ctx, p.id, 'name', 'apply');
    expect(getProduct(db, collectionId, p.id)).toMatchObject({
      name: 'Covered hopper',
      localOverrides: ['roadNumber'],
    });
    // Keep my road number: it stays mine.
    answerCatalogOffer(db, ctx, p.id, 'roadNumber', 'keep');
    expect(getProduct(db, collectionId, p.id)).toMatchObject({
      factoryRoadNumber: '378212',
      localOverrides: ['roadNumber'],
    });
    expect(catalogCard(db, collectionId, p.id).offers).toEqual([]);
    expect(() => answerCatalogOffer(db, ctx, p.id, 'roadNumber', 'apply')).toThrow(/isn't waiting/);
  });

  it('refuses a product already linked, or one in the trash', () => {
    const { db, ctx, product } = world();
    const p = product();
    linkToCatalogProduct(db, ctx, p.id, catalogHopper());
    expect(() => linkToCatalogProduct(db, ctx, p.id, catalogHopper())).toThrow(/already linked/);
  });

  it('can’t apply a list entry the collection doesn’t have, and says so', () => {
    const { db, ctx, product } = world();
    const p = product({ factoryRoadNameId: null });
    linkToCatalogProduct(db, ctx, p.id, catalogHopper({ roadNameKey: 'road:gtw' }));
    expect(() => answerCatalogOffer(db, ctx, p.id, 'roadNameKey', 'apply')).toThrow(/no entry for road:gtw/);
  });

  it('takes the catalog’s paint scheme by the name of the collection’s entry', () => {
    const { db, ctx, collectionId, keyed, product } = world();
    const noodle = keyed('paint_scheme', { name: 'Wet noodle' }, null);
    const p = product();
    linkToCatalogProduct(db, ctx, p.id, catalogHopper({ paintScheme: 'wet noodle' }));
    answerCatalogOffer(db, ctx, p.id, 'paintScheme', 'apply');
    expect(getProduct(db, collectionId, p.id).factoryPaintSchemeId).toBe(noodle.id);
  });
});

describe('a lookup answer and Link, bound to the product as it was (Codex review of ed9de69)', () => {
  it('keeps an answer only for the version asked, and links only to the product it found', () => {
    const { db, ctx, collectionId, product } = world();
    const p = product();
    const query = { maker: 'mfr:atlas', catalog: '50005840', road: '378211' };
    const found = { productId: catalogHopper().id, revision: 3, similar: [] };
    expect(recordLookupForVersion(db, collectionId, p.id, p.version + 1, query, found)).toBe(false);
    expect(catalogCard(db, collectionId, p.id).lookup).toBeNull();
    expect(recordLookupForVersion(db, collectionId, p.id, p.version, query, found)).toBe(true);

    const otherId = '01a22ce3-0000-7000-8000-0000000000ff';
    expect(() => linkToLookupMatch(db, ctx, p.id, p.version, otherId, catalogHopper({ id: otherId }))).toThrow(
      /isn't the catalog product found/,
    );
    expect(() => linkToLookupMatch(db, ctx, p.id, p.version + 1, catalogHopper().id, catalogHopper())).toThrow(
      /changed since/,
    );
    // The catalog merged the match into another product since: that one is linked.
    linkToLookupMatch(db, ctx, p.id, p.version, catalogHopper().id, catalogHopper({ id: otherId }));
    expect(getProduct(db, collectionId, p.id)).toMatchObject({ source: 'community', communityId: otherId });
  });

  it('forgets an answer asked with a manufacturer key the product no longer has (Codex review of 80fa75e)', () => {
    const { db, ctx, collectionId, atlas, product } = world();
    const p = product();
    const query = { maker: 'mfr:atlas', catalog: '50005840', road: '378211' };
    const found = { productId: catalogHopper().id, revision: 3, similar: [] };
    expect(recordLookupForVersion(db, collectionId, p.id, p.version, query, found)).toBe(true);
    // A list merge repoints the product without a new version.
    db.$client.prepare('update manufacturers set global_key = ? where id = ?').run('mfr:atlas-model', atlas.id);
    // The card doesn't offer it either, so the page asks again.
    expect(catalogCard(db, collectionId, p.id).lookup).toBeNull();
    expect(() => linkToLookupMatch(db, ctx, p.id, p.version, catalogHopper().id, catalogHopper())).toThrow(
      /isn't the catalog product found/,
    );
    expect(recordLookupForVersion(db, collectionId, p.id, p.version, query, found)).toBe(false);
  });
});

describe('after review', () => {
  const sent = (w: ReturnType<typeof world>, input: Record<string, unknown> = {}) => {
    const p = w.product(input);
    markSentToCatalog(w.db, w.ctx, buildCatalogSubmission(w.db, w.collectionId, { productIds: [p.id] }), {
      p1: 'sub-1',
    });
    return p;
  };
  const answer = (extra: Record<string, unknown>) => ({
    id: 'sub-1',
    status: 'approved',
    reviewNote: null,
    publishedId: null,
    publishedRevision: null,
    published: null,
    corrected: null,
    waitingForListEntry: false,
    withdrawn: false,
    ...extra,
  });

  it('links an approved product to the snapshot, offering only what the reviewer changed', () => {
    const w = world();
    const p = sent(w);
    // Changed after sending: stays the person's, not offered as Apply.
    updateProduct(w.db, w.ctx, p.id, { version: p.version, factoryRoadNumber: '378299' });
    const published = catalogHopper({ name: 'Cylindrical covered hopper', licence: 'CC-BY-4.0', credit: 'Atlas' });
    const outcome = recordSubmissionStatus(
      w.db,
      w.ctx,
      p.id,
      answer({
        publishedId: published.id,
        publishedRevision: 3,
        published,
        corrected: { name: {} },
        reviewNote: 'Name as on the box.',
      }),
    );
    expect(outcome).toBe('linked');
    expect(getProduct(w.db, w.collectionId, p.id)).toMatchObject({
      source: 'community',
      communityLicence: 'CC-BY-4.0',
      communityCredit: 'Atlas',
      localOverrides: ['name', 'roadNumber'],
    });
    const card = catalogCard(w.db, w.collectionId, p.id);
    expect(card).toMatchObject({ state: 'approved', reviewNote: 'Name as on the box.' });
    expect(card.offers.map((o) => o.field)).toEqual(['name']);
  });

  it('records a rejection with its note, and ignores an answer for another submission', () => {
    const w = world();
    const p = sent(w);
    expect(recordSubmissionStatus(w.db, w.ctx, p.id, answer({ id: 'other', status: 'rejected' }))).toBe('ignored');
    expect(recordSubmissionStatus(w.db, w.ctx, p.id, answer({ status: 'pending' }))).toBe('pending');
    expect(
      recordSubmissionStatus(w.db, w.ctx, p.id, answer({ status: 'rejected', reviewNote: 'A repaint, not as sold.' })),
    ).toBe('rejected');
    expect(catalogCard(w.db, w.collectionId, p.id)).toMatchObject({
      state: 'rejected',
      reviewNote: 'A repaint, not as sold.',
    });
  });

  it('leaves a product the catalog withdrew as the collection’s own, and says so', () => {
    const w = world();
    const p = sent(w);
    expect(recordSubmissionStatus(w.db, w.ctx, p.id, answer({ withdrawn: true }))).toBe('withdrawn');
    expect(getProduct(w.db, w.collectionId, p.id).source).toBe('local');
    expect(catalogCard(w.db, w.collectionId, p.id).withdrawnByCatalog).toBe(true);
  });

  it('keeps waiting while the approved product waits for a list entry', () => {
    const w = world();
    const p = sent(w);
    expect(recordSubmissionStatus(w.db, w.ctx, p.id, answer({ waitingForListEntry: true }))).toBe(
      'waiting_for_list_entry',
    );
    expect(catalogCard(w.db, w.collectionId, p.id).state).toBe('submitted');
  });

  it('lists a pack’s new pieces with it when asking for answers', () => {
    const w = world();
    const piece = w.product({ name: 'Hopper A', catalogNumber: '50005841' });
    const pack = w.product({ name: '2-pack', catalogNumber: '50005899', piecesPerPack: 2, factoryRoadNumber: null });
    setProductContents(w.db, w.ctx, pack.id, [{ childProductId: piece.id, quantity: 2 }]);
    const built = buildCatalogSubmission(w.db, w.collectionId, { productIds: [pack.id] });
    markSentToCatalog(w.db, w.ctx, built, { p1: 'sub-piece', p2: 'sub-pack' });
    expect(
      waitingSubmissions(w.db, w.collectionId, pack.id)
        .map((x) => x.submissionId)
        .sort(),
    ).toEqual(['sub-pack', 'sub-piece']);
  });
});
