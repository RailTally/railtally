// Linking products to the community catalog and Apply / Keep mine (docs/community-catalog.md
// §6.2, D4 S4, 2026-12-12).

import { afterEach, describe, expect, it } from 'vitest';
import {
  answerCatalogOffer,
  buildCatalogSubmission,
  buildCorrection,
  type CatalogFacts,
  type CatalogProduct,
  canSendToCatalog,
  catalogCandidates,
  catalogCard,
  correctionsOffered,
  createItem,
  createProduct,
  createReference,
  deleteProduct,
  dismissCorrection,
  followReplacement,
  forgetCatalogSubmissions,
  getProduct,
  getReference,
  linkToCatalogProduct,
  linkToLookupMatch,
  markSentToCatalog,
  mergeReference,
  recordLookupForVersion,
  recordSubmissionStatus,
  setProductContents,
  showDismissedCorrections,
  updateProduct,
  updateReference,
  waitingSubmissions,
  withRoadMark,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const TABLE = {
  manufacturer: 'manufacturers',
  road_name: 'road_names',
  paint_scheme: 'reference_values',
  car_type: 'reference_values',
} as const;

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

  it('reads a retired car type key as the one that replaced it (Antigravity review of cc8fc76)', () => {
    const { db, ctx, collectionId, keyed, product } = world();
    const boxcar = keyed('car_type', { name: 'Boxcar' }, 'car_type:boxcar');
    // Already a Boxcar: a catalog product still saying "40' boxcar" is the same car type.
    const same = product({ carTypeId: boxcar.id });
    linkToCatalogProduct(db, ctx, same.id, catalogHopper({ carTypeKey: 'car_type:boxcar-40' }));
    expect(getProduct(db, collectionId, same.id).localOverrides).toEqual([]);
    // No car type yet: Apply takes Boxcar.
    const p = product({ catalogNumber: '50005841' });
    linkToCatalogProduct(db, ctx, p.id, catalogHopper({ catalogNumber: '50005841', carTypeKey: 'car_type:boxcar-40' }));
    expect(catalogCard(db, collectionId, p.id).offers).toEqual([
      { field: 'carTypeKey', mine: null, catalog: 'car_type:boxcar' },
    ]);
    answerCatalogOffer(db, ctx, p.id, 'carTypeKey', 'apply');
    expect(getProduct(db, collectionId, p.id).carTypeId).toBe(boxcar.id);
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

describe('Apply with facts checked against each other (review C8)', () => {
  it('applies a category with the waiting attributes, so neither gets stuck on the other', () => {
    const { db, ctx, collectionId, product } = world();
    const p = product({ attributes: { length_scale_ft: 50 } });
    linkToCatalogProduct(
      db,
      ctx,
      p.id,
      catalogHopper({ category: 'locomotive', attributes: { factory_dcc: 'dcc_sound' } }),
    );
    expect(catalogCard(db, collectionId, p.id).offers.map((o) => o.field)).toEqual(['category', 'attributes']);
    answerCatalogOffer(db, ctx, p.id, 'category', 'apply');
    expect(getProduct(db, collectionId, p.id)).toMatchObject({
      category: 'locomotive',
      attributes: { factory_dcc: 'dcc_sound' },
      localOverrides: [],
    });
    expect(catalogCard(db, collectionId, p.id).offers).toEqual([]);
  });
});

describe('a product number and "only sold in a set" (review Q3)', () => {
  it('applying the catalog’s number makes a set-only piece one sold on its own', () => {
    const { db, ctx, collectionId, product } = world();
    const p = product({ catalogNumber: null, soldOnlyInSet: true });
    linkToCatalogProduct(db, ctx, p.id, catalogHopper());
    expect(catalogCard(db, collectionId, p.id).offers.map((o) => o.field)).toEqual(['catalogNumber', 'inSetOnly']);
    answerCatalogOffer(db, ctx, p.id, 'catalogNumber', 'apply');
    expect(getProduct(db, collectionId, p.id)).toMatchObject({ catalogNumberRaw: '50005840', soldOnlyInSet: false });
    expect(catalogCard(db, collectionId, p.id).offers).toEqual([]);
  });

  it('applying "only in a set" takes the number away and answers its offer', () => {
    const { db, ctx, collectionId, product } = world();
    const p = product();
    linkToCatalogProduct(db, ctx, p.id, catalogHopper({ catalogNumber: '', inSetOnly: true }));
    expect(catalogCard(db, collectionId, p.id).offers.map((o) => o.field)).toEqual(['catalogNumber', 'inSetOnly']);
    answerCatalogOffer(db, ctx, p.id, 'inSetOnly', 'apply');
    expect(getProduct(db, collectionId, p.id)).toMatchObject({ catalogNumberRaw: null, soldOnlyInSet: true });
    expect(catalogCard(db, collectionId, p.id).offers).toEqual([]);
  });
});

describe('offers for a road made private after they were saved (Codex review F3)', () => {
  it('drops them when a private road is picked after linking, and Apply changes nothing', () => {
    const { db, ctx, collectionId, keyed, product } = world();
    const p = product({ factoryRoadNameId: null });
    linkToCatalogProduct(db, ctx, p.id, catalogHopper());
    // The catalog's blank mark is its road's own (W41), which this product doesn't have.
    expect(catalogCard(db, collectionId, p.id).offers.map((o) => o.field)).toEqual(['roadNameKey', 'reportingMark']);
    const valley = keyed('road_name', { name: 'Valley Lines', kind: 'class1' }, null);
    const v = getReference(db, collectionId, 'road_name', valley.id);
    updateReference(db, ctx, 'road_name', valley.id, { version: v.version, shareWithCommunity: false });
    const now = getProduct(db, collectionId, p.id);
    updateProduct(db, ctx, p.id, { version: now.version, factoryRoadNameId: valley.id });
    expect(catalogCard(db, collectionId, p.id).offers).toEqual([]);
    expect(() => answerCatalogOffer(db, ctx, p.id, 'roadNameKey', 'apply')).toThrow(/keep private/);
    expect(getProduct(db, collectionId, p.id).factoryRoadNameId).toBe(valley.id);
  });

  it('drops them when the road’s sharing is turned off after linking', () => {
    const { db, ctx, collectionId, cn, product } = world();
    const p = product();
    // A mark other than the road's own (the road's own reads as blank: W41).
    linkToCatalogProduct(db, ctx, p.id, catalogHopper({ reportingMark: 'CNA' }));
    expect(catalogCard(db, collectionId, p.id).offers.map((o) => o.field)).toEqual(['reportingMark']);
    const road = getReference(db, collectionId, 'road_name', cn.id);
    updateReference(db, ctx, 'road_name', cn.id, { version: road.version, shareWithCommunity: false });
    expect(catalogCard(db, collectionId, p.id).offers).toEqual([]);
    expect(() => answerCatalogOffer(db, ctx, p.id, 'reportingMark', 'apply')).toThrow(/keep private/);
    expect(getProduct(db, collectionId, p.id)).toMatchObject({ factoryReportingMark: null, catalogOffers: null });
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

  it('a suggested maker: Apply links the entry to the key the catalog listed it under (2026-12-12)', () => {
    const w = world();
    const jackson = w.keyed('manufacturer', { name: 'Jackson Railcar' }, null);
    const p = sent(w, { manufacturerId: jackson.id, catalogNumber: 'N601019' });
    const published = catalogHopper({ manufacturerKey: 'mfr:jackson-railcar', catalogNumber: 'N601019' });
    expect(recordSubmissionStatus(w.db, w.ctx, p.id, answer({ published, corrected: { manufacturerKey: {} } }))).toBe(
      'linked',
    );
    // Not by itself: the reviewer may have picked another maker (Codex review of fa556a9).
    expect(getReference(w.db, w.collectionId, 'manufacturer', jackson.id).globalKey).toBeNull();
    const offer = catalogCard(w.db, w.collectionId, p.id).offers.find((o) => o.field === 'manufacturerKey');
    expect(offer).toMatchObject({
      catalog: 'mfr:jackson-railcar',
      linksEntry: { id: jackson.id, name: 'Jackson Railcar', key: 'mfr:jackson-railcar' },
    });
    // Only the entry and key the card showed.
    expect(() =>
      answerCatalogOffer(w.db, w.ctx, p.id, 'manufacturerKey', 'apply', { entryId: jackson.id, key: 'mfr:atlas' }),
    ).toThrow(expect.objectContaining({ code: 'validation_failed' }));
    expect(() => answerCatalogOffer(w.db, w.ctx, p.id, 'manufacturerKey', 'apply')).toThrow();
    expect(getReference(w.db, w.collectionId, 'manufacturer', jackson.id).globalKey).toBeNull();
    answerCatalogOffer(w.db, w.ctx, p.id, 'manufacturerKey', 'apply', {
      entryId: jackson.id,
      key: 'mfr:jackson-railcar',
    });
    expect(getReference(w.db, w.collectionId, 'manufacturer', jackson.id).globalKey).toBe('mfr:jackson-railcar');
    const after = getProduct(w.db, w.collectionId, p.id);
    expect(after.manufacturerId).toBe(jackson.id);
    expect(after.localOverrides).not.toContain('manufacturerKey');
    // A trashed product answers no offer (it could reach a shared list entry).
    const other = sent(w, { manufacturerId: jackson.id, catalogNumber: 'N601020' });
    recordSubmissionStatus(w.db, w.ctx, other.id, answer({ published: catalogHopper({ name: 'Renamed' }) }));
    deleteProduct(w.db, w.ctx, other.id);
    expect(() => answerCatalogOffer(w.db, w.ctx, other.id, 'name', 'apply')).toThrow(/trash/);
    expect(catalogCard(w.db, w.collectionId, p.id).offers.map((o) => o.field)).not.toContain('manufacturerKey');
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

  it('reads a blank mark and the road’s own as the same, linked or approved (the maintainer, 2026-12-18, W41)', () => {
    const w = world();
    // Linked: the catalog has the road's own mark written out, the product leaves it blank.
    const p = w.product();
    linkToCatalogProduct(w.db, w.ctx, p.id, catalogHopper({ reportingMark: 'CN' }));
    expect(getProduct(w.db, w.collectionId, p.id).localOverrides).toEqual([]);
    expect(catalogCard(w.db, w.collectionId, p.id).offers).toEqual([]);
    // Typing the road's own mark in changes nothing; another mark is the person's.
    let v = getProduct(w.db, w.collectionId, p.id).version;
    updateProduct(w.db, w.ctx, p.id, { version: v, factoryReportingMark: 'cn' });
    expect(getProduct(w.db, w.collectionId, p.id).localOverrides).toEqual([]);
    expect(correctionsOffered(w.db, w.collectionId, p.id)).toEqual([]);
    v = getProduct(w.db, w.collectionId, p.id).version;
    updateProduct(w.db, w.ctx, p.id, { version: v, factoryReportingMark: 'GATX' });
    expect(getProduct(w.db, w.collectionId, p.id).localOverrides).toEqual(['reportingMark']);

    // Approved: a road the catalog didn't have went with its mark filled in, and the reviewer
    // added the road to the list. The copy's blank mark is in step with what was published.
    const gcl = createReference(w.db, w.ctx, 'road_name', {
      name: 'Gulf Coast Line',
      reportingMark: 'GCL',
      kind: 'class1',
    });
    const q = sent(w, { factoryRoadNameId: gcl.id, catalogNumber: '7' });
    const published = catalogHopper({
      id: '01a22ce3-0000-7000-8000-000000000007',
      catalogNumber: '7',
      roadNameKey: 'road:gcl',
      reportingMark: 'GCL',
    });
    expect(
      recordSubmissionStatus(w.db, w.ctx, q.id, answer({ publishedId: published.id, publishedRevision: 3, published })),
    ).toBe('linked');
    expect(getProduct(w.db, w.collectionId, q.id).localOverrides).not.toContain('reportingMark');
    expect(catalogCard(w.db, w.collectionId, q.id).offers.map((o) => o.field)).not.toContain('reportingMark');
  });

  it('compares the mark a blank stands for, never a private road’s, and keeps overrides in step when a road’s mark changes (reviews of 0cba301)', () => {
    const w = world();
    // A copy on CN with a blank mark, linked to a catalog copy that writes CN out.
    const p = w.product();
    linkToCatalogProduct(w.db, w.ctx, p.id, catalogHopper({ reportingMark: 'CN' }));
    const overrides = () => getProduct(w.db, w.collectionId, p.id).localOverrides;
    const editMark = (mark: string) => {
      const road = getReference(w.db, w.collectionId, 'road_name', w.cn.id);
      updateReference(w.db, w.ctx, 'road_name', w.cn.id, { version: road.version, reportingMark: mark });
    };
    expect(overrides()).toEqual([]);
    // The road's mark changes here: the product now means CNA, the catalog still says CN.
    editMark('CNA');
    expect(overrides()).toEqual(['reportingMark']);
    // A correction sends the mark the product means, never a blank.
    expect(buildCorrection(w.db, w.collectionId, p.id, { fields: ['reportingMark'] }).batch.items[0]?.changes).toEqual({
      reportingMark: 'CNA',
    });
    editMark('CN');
    expect(overrides()).toEqual([]);
    // The road's mark typed in any case is still the road's own.
    let v = getProduct(w.db, w.collectionId, p.id).version;
    updateProduct(w.db, w.ctx, p.id, { version: v, factoryReportingMark: 'cn' });
    expect(overrides()).toEqual([]);
    v = getProduct(w.db, w.collectionId, p.id).version;
    updateProduct(w.db, w.ctx, p.id, { version: v, factoryReportingMark: null });

    // The other way round: the product writes CN out, the catalog leaves it blank on CN.
    const c = w.product({ factoryReportingMark: 'CN', catalogNumber: '9' });
    linkToCatalogProduct(
      w.db,
      w.ctx,
      c.id,
      catalogHopper({ id: '01a22ce3-0000-7000-8000-000000000009', catalogNumber: '9' }),
    );
    const cOverrides = () => getProduct(w.db, w.collectionId, c.id).localOverrides;
    expect(cOverrides()).toEqual([]);
    editMark('CNA');
    expect(cOverrides()).toEqual(['reportingMark']);
    editMark('CN');
    expect(cOverrides()).toEqual([]);

    // A blank on another road is that road's mark, not this one's.
    const bnsf = w.keyed('road_name', { name: 'BNSF Railway', reportingMark: 'BNSF', kind: 'class1' }, 'road:bnsf');
    const other = withRoadMark(w.db, w.collectionId, getProduct(w.db, w.collectionId, p.id), {
      ...(getProduct(w.db, w.collectionId, p.id).communityFacts as unknown as CatalogFacts),
      roadNameKey: 'road:bnsf',
      reportingMark: null,
    });
    expect(other.reportingMark).toBe('BNSF');
    // A road kept private is never read for its mark.
    const r = getReference(w.db, w.collectionId, 'road_name', bnsf.id);
    updateReference(w.db, w.ctx, 'road_name', bnsf.id, { version: r.version, shareWithCommunity: false });
    expect(
      withRoadMark(w.db, w.collectionId, getProduct(w.db, w.collectionId, p.id), { ...other, reportingMark: null })
        .reportingMark,
    ).toBeNull();

    // Apply on the catalog's road brings its mark along.
    const q = w.product({ factoryRoadNameId: null, catalogNumber: '8' });
    linkToCatalogProduct(
      w.db,
      w.ctx,
      q.id,
      catalogHopper({ id: '01a22ce3-0000-7000-8000-000000000008', catalogNumber: '8' }),
    );
    expect(catalogCard(w.db, w.collectionId, q.id).offers.map((o) => o.field)).toEqual([
      'roadNameKey',
      'reportingMark',
    ]);
    // The mark offered is the one Apply writes: the catalog road's own.
    expect(catalogCard(w.db, w.collectionId, q.id).offers[1]).toMatchObject({ mine: null, catalog: 'CN' });
    answerCatalogOffer(w.db, w.ctx, q.id, 'roadNameKey', 'apply');
    expect(catalogCard(w.db, w.collectionId, q.id).offers).toEqual([]);
    expect(getProduct(w.db, w.collectionId, q.id).localOverrides).toEqual([]);
  });

  it('never offers the catalog’s road, mark or paint for a road name kept private (review D2)', () => {
    const w = world();
    const valley = w.keyed('road_name', { name: 'Valley Lines', kind: 'class1' }, null);
    const v = getReference(w.db, w.collectionId, 'road_name', valley.id);
    updateReference(w.db, w.ctx, 'road_name', valley.id, { version: v.version, shareWithCommunity: false });
    const p = sent(w, { factoryRoadNameId: valley.id, factoryReportingMark: 'VL' });
    // The reviewer filled in a road the sender left blank on purpose.
    const published = catalogHopper({ reportingMark: 'CN' });
    recordSubmissionStatus(
      w.db,
      w.ctx,
      p.id,
      answer({ publishedId: published.id, publishedRevision: 3, published, corrected: { roadNameKey: {} } }),
    );
    expect(getProduct(w.db, w.collectionId, p.id).factoryRoadNameId).toBe(valley.id);
    const card = catalogCard(w.db, w.collectionId, p.id);
    expect(card.offers.map((o) => o.field)).toEqual([]);
    expect(card.corrections).toEqual([]);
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

describe('suggesting corrections (D4 S5)', () => {
  const copied = (w: ReturnType<typeof world>, extra: Partial<CatalogProduct> = {}) => {
    const p = w.product();
    linkToCatalogProduct(w.db, w.ctx, p.id, catalogHopper(extra));
    return getProduct(w.db, w.collectionId, p.id);
  };

  it('offers what the person changed and the catalog can correct, and builds the update', () => {
    const w = world();
    const p = copied(w);
    updateProduct(w.db, w.ctx, p.id, { version: p.version, name: 'Covered hopper, 3-bay', releaseLabel: 'Run 9' });
    const offered = correctionsOffered(w.db, w.collectionId, p.id);
    // A release label isn't corrected this way.
    expect(offered.map((o) => o.field)).toEqual(['name']);
    const built = buildCorrection(w.db, w.collectionId, p.id, { fields: ['name'], sourceNote: 'Box end' });
    expect(built.batch.items).toEqual([
      {
        kind: 'update',
        ref: 'p1',
        productId: catalogHopper().id,
        baseRevision: 3,
        changes: { name: 'Covered hopper, 3-bay' },
        unlisted: [],
        sourceNote: 'Box end',
      },
    ]);
    expect(() => buildCorrection(w.db, w.collectionId, p.id, { fields: ['releaseLabel'] })).toThrow();
    expect(catalogCard(w.db, w.collectionId, p.id).corrections.map((c) => c.field)).toEqual(['name']);
  });

  it('never offers clearing a road name kept private', () => {
    const w = world();
    const p = copied(w);
    w.db.$client.prepare('update road_names set share_with_community = 0 where id = ?').run(w.cn.id);
    expect(correctionsOffered(w.db, w.collectionId, p.id)).toEqual([]);
  });

  it('never offers clearing the road, mark or paint a private road keeps, even once marked as differing (review C11)', () => {
    const w = world();
    const noodle = w.keyed('paint_scheme', { name: 'Wet noodle' }, null);
    const p = w.product({ factoryReportingMark: 'CNA', factoryPaintSchemeId: noodle.id });
    linkToCatalogProduct(w.db, w.ctx, p.id, catalogHopper({ reportingMark: 'CNA', paintScheme: 'Wet noodle' }));
    const cn = getReference(w.db, w.collectionId, 'road_name', w.cn.id);
    updateReference(w.db, w.ctx, 'road_name', cn.id, { version: cn.version, shareWithCommunity: false });
    expect(getProduct(w.db, w.collectionId, p.id).localOverrides).toEqual([
      'paintScheme',
      'reportingMark',
      'roadNameKey',
    ]);
    expect(correctionsOffered(w.db, w.collectionId, p.id)).toEqual([]);
  });

  it('waits while one is under review, links the approved revision, and offers a refused value only once changed', () => {
    const w = world();
    const p = copied(w);
    updateProduct(w.db, w.ctx, p.id, { version: p.version, name: 'Hopper 3-bay' });
    markSentToCatalog(w.db, w.ctx, buildCorrection(w.db, w.collectionId, p.id, { fields: ['name'] }), {
      p1: 'corr-1',
    });
    expect(correctionsOffered(w.db, w.collectionId, p.id)).toEqual([]);
    const answer = (extra: Record<string, unknown>) => ({
      id: 'corr-1',
      reviewNote: null,
      publishedId: null,
      publishedRevision: null,
      published: null,
      corrected: null,
      waitingForListEntry: false,
      withdrawn: false,
      ...extra,
    });
    expect(
      recordSubmissionStatus(w.db, w.ctx, p.id, answer({ status: 'rejected', reviewNote: 'Box says 2-bay' })),
    ).toBe('rejected');
    expect(correctionsOffered(w.db, w.collectionId, p.id)).toEqual([]);
    const again = getProduct(w.db, w.collectionId, p.id);
    updateProduct(w.db, w.ctx, p.id, { version: again.version, name: 'Hopper, 3 bays' });
    expect(correctionsOffered(w.db, w.collectionId, p.id).map((o) => o.field)).toEqual(['name']);

    const now = getProduct(w.db, w.collectionId, p.id);
    markSentToCatalog(w.db, w.ctx, buildCorrection(w.db, w.collectionId, p.id, { fields: ['name'] }), {
      p1: 'corr-2',
    });
    const published = catalogHopper({ name: 'Hopper, 3 bays', revision: 4 });
    expect(
      recordSubmissionStatus(w.db, w.ctx, p.id, { ...answer({ status: 'approved', published }), id: 'corr-2' }),
    ).toBe('linked');
    expect(getProduct(w.db, w.collectionId, p.id)).toMatchObject({
      source: 'community',
      communityRevision: 4,
      localOverrides: [],
      version: now.version + 1,
    });
    expect(catalogCard(w.db, w.collectionId, p.id)).toMatchObject({ state: 'approved', offers: [], corrections: [] });
  });

  it('points a copy to the product that replaced its catalog product, offering what differs', () => {
    const w = world();
    const p = copied(w);
    const replacement = catalogHopper({ id: '01a22ce3-0000-7000-8000-0000000000cc', name: 'Hopper (merged)' });
    expect(() => followReplacement(w.db, w.ctx, p.id, 'someone-else', replacement)).toThrow(/already linked/);
    followReplacement(w.db, w.ctx, p.id, catalogHopper().id, replacement);
    expect(getProduct(w.db, w.collectionId, p.id).communityId).toBe(replacement.id);
    expect(catalogCard(w.db, w.collectionId, p.id).offers.map((o) => o.field)).toEqual(['name']);
  });
});

describe('the bulk page list (D4 S5)', () => {
  it('lists the collection’s own products with their state and whether they can go', () => {
    const w = world();
    const a = w.product({ name: 'A hopper' });
    const b = w.product({ name: 'B boxcar', catalogNumber: null });
    const c = w.product({ name: 'C linked' });
    linkToCatalogProduct(w.db, w.ctx, c.id, catalogHopper());
    for (const p of [a, b, c]) createItem(w.db, w.ctx, { productId: p.id });
    const rows = catalogCandidates(w.db, w.collectionId);
    expect(rows.map((r) => [r.productId, r.check.ok])).toEqual([
      [a.id, true],
      [b.id, false],
    ]);
    // A maker the catalog doesn't list yet can't be looked up, but can be sent (Q4).
    const jackson = w.keyed('manufacturer', { name: 'Jackson Railcar' }, null);
    const d = w.product({ name: 'D tank car', manufacturerId: jackson.id, catalogNumber: 'N601019' });
    createItem(w.db, w.ctx, { productId: d.id });
    const byId = new Map(catalogCandidates(w.db, w.collectionId).map((r) => [r.productId, r]));
    expect(byId.get(a.id)?.canLookup).toBe(true);
    expect(byId.get(d.id)).toMatchObject({ canLookup: false, check: { ok: true } });
  });

  it('gives each product’s road name and number, look-alikes in road number order', () => {
    const w = world();
    const ten = w.product({ name: "60' Box Car", catalogNumber: '50006527', factoryRoadNumber: '10' });
    const nine = w.product({ name: "60' Box Car", catalogNumber: '50006526', factoryRoadNumber: '9' });
    for (const p of [ten, nine]) createItem(w.db, w.ctx, { productId: p.id });
    expect(catalogCandidates(w.db, w.collectionId).map((r) => [r.productId, r.roadNameId, r.roadNumber])).toEqual([
      [nine.id, w.cn.id, '9'],
      [ten.id, w.cn.id, '10'],
    ]);
  });

  it('leaves out products nothing uses, but keeps the pieces of a pack an item uses', () => {
    const w = world();
    const leftover = w.product({ name: 'Leftover set', catalogNumber: '10330', factoryRoadNumber: null });
    const trashedOnly = w.product({ name: 'Trashed one', catalogNumber: 'T-1' });
    const piece = w.product({ name: 'Coach', catalogNumber: 'C-1', factoryRoadNumber: null });
    const pack = w.product({ name: 'Set', catalogNumber: '10764', piecesPerPack: 1, factoryRoadNumber: null });
    w.db.$client
      .prepare(
        'insert into product_contents (id, collection_id, parent_product_id, child_product_id, quantity, position) values (?, ?, ?, ?, 1, 0)',
      )
      .run('01a22ce3-0000-7000-8000-00000000c0c0', w.collectionId, pack.id, piece.id);
    createItem(w.db, w.ctx, { productId: pack.id });
    const gone = createItem(w.db, w.ctx, { productId: trashedOnly.id });
    w.db.$client.prepare('update items set deleted_at = 1 where id = ?').run(gone.id);
    const names = catalogCandidates(w.db, w.collectionId).map((r) => r.name);
    expect(names).toEqual(['Coach', 'Set']);
    expect(names).not.toContain(leftover.name);
  });
});

describe('review fixes for S5 (Codex adversarial review of 0a9a55c)', () => {
  it('lets a copy suggest again when its correction was superseded', () => {
    const w = world();
    const p = w.product();
    linkToCatalogProduct(w.db, w.ctx, p.id, catalogHopper());
    const now = getProduct(w.db, w.collectionId, p.id);
    updateProduct(w.db, w.ctx, p.id, { version: now.version, name: 'Hopper 3-bay' });
    markSentToCatalog(w.db, w.ctx, buildCorrection(w.db, w.collectionId, p.id, { fields: ['name'] }), {
      p1: 'corr-1',
    });
    const outcome = recordSubmissionStatus(w.db, w.ctx, p.id, {
      id: 'corr-1',
      status: 'superseded',
      reviewNote: null,
      publishedId: null,
      publishedRevision: null,
      published: null,
      corrected: null,
      waitingForListEntry: false,
      withdrawn: false,
    });
    expect(outcome).toBe('superseded');
    expect(catalogCard(w.db, w.collectionId, p.id).state).toBe('none');
    expect(correctionsOffered(w.db, w.collectionId, p.id).map((o) => o.field)).toEqual(['name']);
  });

  it('refuses a batch the catalog would refuse whole: over 200 items with pack pieces', () => {
    const w = world();
    const pieces = Array.from(
      { length: 200 },
      (_, n) => w.product({ name: `Car ${n}`, catalogNumber: `P-${n}`, factoryRoadNumber: null }).id,
    );
    const pack = w.product({ name: 'Big set', catalogNumber: 'SET-1', piecesPerPack: 200, factoryRoadNumber: null });
    setProductContents(
      w.db,
      w.ctx,
      pack.id,
      pieces.map((id) => ({ childProductId: id, quantity: 1 })),
    );
    // Said up front (Codex review of 8827996), and refused when built.
    expect(canSendToCatalog(w.db, w.collectionId, pack.id).problems.map((p) => p.code)).toEqual(['too_many_pieces']);
    expect(() => buildCatalogSubmission(w.db, w.collectionId, { productIds: [pack.id] })).toThrow();
  });
});

describe('leftovers before S6 (2026-12-12)', () => {
  it('shows dismissed corrections again, and the card counts them meanwhile', () => {
    const w = world();
    const p = w.product();
    linkToCatalogProduct(w.db, w.ctx, p.id, catalogHopper());
    const now = getProduct(w.db, w.collectionId, p.id);
    updateProduct(w.db, w.ctx, p.id, { version: now.version, name: 'Hopper 3-bay' });
    dismissCorrection(w.db, w.ctx, p.id, 'name');
    expect(catalogCard(w.db, w.collectionId, p.id)).toMatchObject({ corrections: [], dismissedCorrections: 1 });
    expect(showDismissedCorrections(w.db, w.ctx, p.id)).toBe(1);
    const card = catalogCard(w.db, w.collectionId, p.id);
    expect(card.corrections.map((c) => c.field)).toEqual(['name']);
    expect(card.dismissedCorrections).toBe(0);
  });

  it('a list merge keeps a copy’s record of what differs from the catalog in step', () => {
    const w = world();
    const p = w.product();
    linkToCatalogProduct(w.db, w.ctx, p.id, catalogHopper());
    expect(getProduct(w.db, w.collectionId, p.id).localOverrides).toEqual([]);
    // The person folds CN into an entry of their own that the catalog doesn't know.
    const mine = w.keyed('road_name', { name: 'CN (my spelling)', kind: 'class1' }, null);
    mergeReference(w.db, w.ctx, 'road_name', w.cn.id, mine.id);
    expect(getProduct(w.db, w.collectionId, p.id).localOverrides).toEqual(['roadNameKey']);
  });

  it('renaming a list entry keeps a copy’s record of what differs in step (review C9)', () => {
    const w = world();
    const noodle = w.keyed('paint_scheme', { name: 'Wet noodle' }, null);
    const p = w.product({ factoryPaintSchemeId: noodle.id });
    linkToCatalogProduct(w.db, w.ctx, p.id, catalogHopper({ paintScheme: 'Wet noodle' }));
    expect(getProduct(w.db, w.collectionId, p.id).localOverrides).toEqual([]);
    updateReference(w.db, w.ctx, 'paint_scheme', noodle.id, { version: noodle.version, name: 'Noodle (wet)' });
    expect(getProduct(w.db, w.collectionId, p.id).localOverrides).toEqual(['paintScheme']);
  });

  it('a forgotten key puts every collection’s waiting products back to not sent', () => {
    const w = world();
    const p = w.product();
    markSentToCatalog(w.db, w.ctx, buildCatalogSubmission(w.db, w.collectionId, { productIds: [p.id] }), {
      p1: 'sub-1',
    });
    expect(catalogCard(w.db, w.collectionId, p.id).state).toBe('submitted');
    expect(forgetCatalogSubmissions(w.db, w.ctx.actor)).toBe(1);
    expect(catalogCard(w.db, w.collectionId, p.id).state).toBe('none');
  });
});
