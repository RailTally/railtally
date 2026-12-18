import { products } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addIdentifier,
  addModification,
  buildCatalogSubmission,
  type CatalogFacts,
  type CatalogProduct,
  canSendToCatalog,
  compareAfterApproval,
  createItem,
  createProduct,
  createReference,
  deleteProduct,
  dismissCatalogSend,
  dismissCorrection,
  freshCatalogLookup,
  getProduct,
  markSentToCatalog,
  productFacts,
  recordCatalogLookup,
  setProductContents,
  showDismissedAgain,
  suggestedCorrections,
  updateProduct,
  updateReference,
  useCatalogProduct,
  withRoadMark,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const TABLE = {
  manufacturer: 'manufacturers',
  road_name: 'road_names',
  car_type: 'reference_values',
  paint_scheme: 'reference_values',
  scale: 'scales',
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
  const backyard = keyed('manufacturer', { name: 'Backyard Works' }, null);
  const cn = keyed('road_name', { name: 'Canadian National', reportingMark: 'CN', kind: 'class1' }, 'road:cn');
  // As the built-in list has it: the catalog has this road and its mark.
  db.$client.prepare("update road_names set origin = 'seed' where id = ?").run(cn.id);
  const valley = keyed('road_name', { name: 'Willow Valley', reportingMark: 'WVLY', kind: 'class1' }, null);
  db.$client.prepare('update road_names set share_with_community = 0 where id = ?').run(valley.id);
  const ownRoad = keyed('road_name', { name: 'Pine Ridge Short Line', kind: 'class1' }, null);
  const hopper = keyed('car_type', { name: 'Covered hopper' }, 'car_type:covered-hopper');
  const jenny = keyed('car_type', { name: 'Ore jenny' }, null);
  const stripes = keyed('paint_scheme', { name: 'Willow Valley stripes' }, null);
  const product = (input: Record<string, unknown>) =>
    createProduct(db, ctx, {
      category: 'rolling_stock',
      name: 'Covered hopper',
      manufacturerId: atlas.id,
      catalogNumber: '50005840',
      ...input,
    }).product;
  return { ...s, atlas, backyard, cn, valley, ownRoad, hopper, jenny, stripes, product };
}

const catalogHopper: CatalogProduct = {
  id: '01a22ce3-0000-7000-8000-000000000001',
  revision: 2,
  category: 'rolling_stock',
  manufacturerKey: 'mfr:atlas',
  productLineKey: null,
  catalogNumber: '50005840',
  scaleKey: null,
  name: 'Cylindrical covered hopper',
  roadNameKey: 'road:cn',
  roadNumber: '378211',
  reportingMark: null,
  carTypeKey: 'car_type:covered-hopper',
  prototypeModelKey: null,
  trackSystemKey: null,
  piecesPerPack: 1,
  isKit: false,
  releases: [{ label: 'Release 2', on: '2026-10-01', precision: 'month', msrpMinor: 2995, msrpCurrency: 'USD' }],
  identifiers: [{ kind: 'upc', value: '036000291452' }],
  contents: [],
  licence: 'CC-BY-4.0',
  credit: 'Product data from Atlas, CC BY 4.0',
};

describe('what can be sent to the community catalog', () => {
  it('takes a product the collection made, with a listed manufacturer and a catalog number', () => {
    const { db, collectionId, product } = world();
    const p = product({});
    expect(canSendToCatalog(db, collectionId, p.id)).toEqual({ ok: true, problems: [] });
  });

  it('gives every reason it cannot, as translatable messages', () => {
    const { db, collectionId, product } = world();
    const codes = (id: string) => canSendToCatalog(db, collectionId, id).problems.map((p) => p.code);
    expect(codes(product({ manufacturerId: null, catalogNumber: null }).id)).toEqual([
      'no_manufacturer',
      'no_catalog_number',
    ]);
    // Punctuation alone is no catalog number.
    expect(codes(product({ catalogNumber: ' - ' }).id)).toEqual(['no_catalog_number']);
    expect(codes(product({ catalogNumber: null }).id)).toEqual(['no_catalog_number']);
  });

  it('says up front what the catalog’s own limits would refuse (review C13)', () => {
    const { db, ctx, collectionId, product } = world();
    const codes = (id: string) => canSendToCatalog(db, collectionId, id).problems.map((p) => p.code);
    expect(codes(product({ releaseLabel: 'R'.repeat(81) }).id)).toEqual(['release_label_too_long']);
    const long = product({ name: 'Long code' });
    addIdentifier(db, ctx, long.id, { kind: 'mfr_sku', value: 'X'.repeat(41) });
    expect(codes(long.id)).toEqual(['identifier_too_long']);
    const wrong = product({ name: 'Wrong digit' });
    // A barcode typed before codes were checked, with a wrong check digit.
    db.$client
      .prepare(
        "insert into product_identifiers (id, collection_id, product_id, kind, value, value_norm, created_at) values ('01a22ce3-0000-7000-8000-0000000000ff', ?, ?, 'upc', '036000291453', '036000291453', 0)",
      )
      .run(collectionId, wrong.id);
    expect(codes(wrong.id)).toEqual(['bad_barcode']);
  });

  it('sends a maker not on the list by name, for the reviewer to add (the maintainer, 2026-12-12)', () => {
    const { db, collectionId, product, backyard } = world();
    const homemade = product({ manufacturerId: backyard.id });
    expect(canSendToCatalog(db, collectionId, homemade.id).ok).toBe(true);
    const item = buildCatalogSubmission(db, collectionId, { productIds: [homemade.id] }).batch.items[0];
    expect(item?.facts.manufacturerKey).toBe('');
    expect(item?.unlisted).toContainEqual({ field: 'manufacturerKey', text: 'Backyard Works' });
  });

  it('a piece only sold in a set goes with its set, without a number (the maintainer, 2026-12-12)', () => {
    const { db, ctx, collectionId, product } = world();
    const coach = product({ name: 'Coach', catalogNumber: null, soldOnlyInSet: true, factoryRoadNumber: null });
    const plain = product({ name: 'Plain car', catalogNumber: null, factoryRoadNumber: null });
    const set = product({ name: '5-car set', catalogNumber: '10764', factoryRoadNumber: null });
    setProductContents(db, ctx, set.id, [{ childProductId: coach.id, quantity: 3 }, { childProductId: plain.id }]);
    expect(canSendToCatalog(db, collectionId, coach.id).problems).toEqual([
      expect.objectContaining({
        code: 'only_in_a_set',
        message: expect.objectContaining({ key: 'catalogSend.onlyInASet' }),
      }),
    ]);
    expect(canSendToCatalog(db, collectionId, set.id).problems).toEqual([
      expect.objectContaining({
        code: 'no_catalog_number',
        productId: plain.id,
        message: expect.objectContaining({ key: 'catalogSend.noCatalogNumberPiece' }),
      }),
    ]);
    setProductContents(db, ctx, set.id, [{ childProductId: coach.id, quantity: 3 }]);
    const built = buildCatalogSubmission(db, collectionId, { productIds: [set.id] });
    const piece = built.batch.items.find((i) => i.facts.name === 'Coach');
    expect(piece?.facts).toMatchObject({ catalogNumber: '', inSetOnly: true });
  });

  it('refuses a number on a piece only sold in a set', () => {
    const { product } = world();
    expect(() => product({ catalogNumber: '123', soldOnlyInSet: true })).toThrow(
      expect.objectContaining({ code: 'validation_failed' }),
    );
  });

  it('refuses a trashed product and one copied from the catalog', () => {
    const { db, ctx, collectionId, product } = world();
    const p = product({});
    deleteProduct(db, ctx, p.id);
    expect(canSendToCatalog(db, collectionId, p.id).problems.map((x) => x.code)).toEqual(['in_trash']);
    const copy = useCatalogProduct(db, ctx, catalogHopper);
    expect(canSendToCatalog(db, collectionId, copy.id).problems.map((x) => x.code)).toEqual(['from_catalog']);
  });

  it('checks every piece of a pack, and says which piece stops it', () => {
    const { db, ctx, collectionId, product } = world();
    const good = product({ catalogNumber: '50005841' });
    const bad = product({ name: 'Mystery car', catalogNumber: null });
    const linked = useCatalogProduct(db, ctx, catalogHopper);
    const pack = product({ name: '3-pack', catalogNumber: '50005899', piecesPerPack: 3 });
    setProductContents(db, ctx, pack.id, [
      { childProductId: good.id },
      { childProductId: bad.id },
      { childProductId: linked.id },
    ]);
    const check = canSendToCatalog(db, collectionId, pack.id);
    expect(check.ok).toBe(false);
    // The piece copied from the catalog goes by its catalog id: no problem there.
    expect(check.problems).toEqual([
      expect.objectContaining({
        code: 'no_catalog_number',
        productId: bad.id,
        productName: 'Mystery car',
        piece: true,
      }),
    ]);
  });

  it('refuses a road name kept private when the product name gives it away', () => {
    const { db, collectionId, product, valley } = world();
    const p = product({ name: 'Covered hopper, Willow Valley 101', factoryRoadNameId: valley.id });
    expect(canSendToCatalog(db, collectionId, p.id).problems).toEqual([
      expect.objectContaining({
        code: 'private_road_in_name',
        message: expect.objectContaining({ params: { road: 'Willow Valley' } }),
      }),
    ]);
    const byMark = product({ name: 'WVLY hopper', factoryRoadNameId: valley.id });
    expect(canSendToCatalog(db, collectionId, byMark.id).problems.map((x) => x.code)).toEqual(['private_road_in_name']);
    // Words, not letters: "Willowy" is not "Willow Valley".
    const fine = product({ name: 'Covered hopper 101', factoryRoadNameId: valley.id });
    expect(canSendToCatalog(db, collectionId, fine.id).ok).toBe(true);
  });
});

describe('what is sent (the privacy filter)', () => {
  it('sends the factory facts by global key and nothing of the owner’s own', () => {
    const { db, ctx, collectionId, product, cn, hopper } = world();
    const shop = createReference(db, ctx, 'retailer', { name: 'Corner Hobby Shop', kind: 'store' });
    const location = createReference(db, ctx, 'location', { name: 'Basement shelf 3', kind: 'room' });
    const p = product({
      description: 'My own words about it',
      factoryRoadNameId: cn.id,
      factoryRoadNumber: '378211',
      carTypeId: hopper.id,
      releaseLabel: 'Release 2',
      release: { on: '2026-10-01', precision: 'month' },
      msrp: { amountMinor: 2995, currency: 'USD' },
      attributes: { length_scale_ft: 54 },
    });
    addIdentifier(db, ctx, p.id, { kind: 'upc', value: '036000291452' });
    addIdentifier(db, ctx, p.id, { kind: 'retailer_sku', value: 'CHS-777' });
    addIdentifier(db, ctx, p.id, { kind: 'mfr_sku', value: 'SKU-FROM-SHOP', retailerId: shop.id });
    createItem(db, ctx, {
      category: 'rolling_stock',
      productId: p.id,
      pricePaid: { amountMinor: 1999, currency: 'USD' },
      serialNumber: 'SER-123456',
      notes: 'Bought from my neighbour',
      locationId: location.id,
      boxBarcode: '012345678905',
    });

    const built = buildCatalogSubmission(db, collectionId, { productIds: [p.id], sourceNote: 'the box' });
    expect(built.batch).toEqual({
      items: [
        {
          kind: 'create',
          ref: 'p1',
          unlisted: [],
          sourceNote: 'the box',
          facts: {
            category: 'rolling_stock',
            manufacturerKey: 'mfr:atlas',
            productLineKey: null,
            catalogNumber: '50005840',
            scaleKey: null,
            name: 'Covered hopper',
            roadNameKey: 'road:cn',
            roadNumber: '378211',
            reportingMark: null,
            paintScheme: null,
            carTypeKey: 'car_type:covered-hopper',
            prototypeModelKey: null,
            trackSystemKey: null,
            piecesPerPack: 1,
            isKit: false,
            inSetOnly: false,
            attributes: { length_scale_ft: 54 },
            release: { label: 'Release 2', on: '2026-10-01', precision: 'month', msrpMinor: 2995, msrpCurrency: 'USD' },
            // Normalized the way the catalog matches barcodes (GTIN-14).
            identifiers: [{ kind: 'upc', value: '00036000291452' }],
            contents: [],
          },
        },
      ],
    });
    const wire = JSON.stringify(built.batch);
    for (const secret of [
      'My own words',
      'CHS-777',
      'SKU-FROM-SHOP',
      'Corner Hobby',
      '1999',
      'SER-123456',
      'neighbour',
      'Basement',
      '012345678905',
      p.id,
      collectionId,
    ]) {
      expect(wire).not.toContain(secret);
    }
    expect(built.refs).toEqual({ p1: p.id });
    expect(built.sent[p.id]).toMatchObject({ roadNameKey: 'road:cn', catalogNumber: '50005840' });
  });

  it('leaves a private road name blank (and its mark and paint), and sends made-up entries as unlisted text', () => {
    const { db, collectionId, product, valley, ownRoad, jenny, stripes } = world();
    // A plain name, with the private road's mark typed in as the lettered mark (Codex adversarial review).
    const secret = product({
      factoryRoadNameId: valley.id,
      factoryReportingMark: 'WVLY',
      factoryPaintSchemeId: stripes.id,
      carTypeId: jenny.id,
    });
    const built = buildCatalogSubmission(db, collectionId, { productIds: [secret.id] });
    const sent = built.batch.items[0];
    expect(sent?.facts.roadNameKey).toBeNull();
    expect(sent?.facts.reportingMark).toBeNull();
    expect(sent?.facts.paintScheme).toBeNull();
    expect(sent?.facts.carTypeKey).toBeNull();
    expect(sent?.unlisted).toEqual([{ field: 'carTypeKey', text: 'Ore jenny' }]);
    expect(JSON.stringify(built.batch)).not.toMatch(/Willow|WVLY/);
    expect(built.withheld).toEqual({ [secret.id]: ['roadNameKey', 'reportingMark', 'paintScheme'] });

    const own = product({ factoryRoadNameId: ownRoad.id, factoryPaintSchemeId: stripes.id });
    const second = buildCatalogSubmission(db, collectionId, { productIds: [own.id] }).batch.items[0];
    expect(second?.unlisted).toEqual([{ field: 'roadNameKey', text: 'Pine Ridge Short Line' }]);
    // Shared road, so its paint goes, as text (the catalog keeps paint as text).
    expect(second?.facts.paintScheme).toBe('Willow Valley stripes');
  });

  it('leaves a blank mark for the catalog to fill from its road list, and sends it when the catalog can’t know it (the maintainer, 2026-12-18)', () => {
    const { db, ctx, collectionId, product, cn, valley } = world();
    // A road the catalog has, as the built-in list has it: blank means the road's own mark.
    const listed = product({ factoryRoadNameId: cn.id });
    const first = buildCatalogSubmission(db, collectionId, { productIds: [listed.id] });
    expect(first.batch.items[0]?.facts.reportingMark).toBeNull();
    expect(first.roadMarks).toEqual({ [listed.id]: 'CN' });
    expect(productFacts(db, collectionId, listed.id).roadOwnMark).toEqual({ mark: 'CN', catalogHasIt: true });

    // A road the catalog doesn't have yet: its mark goes with the product.
    const ic = createReference(db, ctx, 'road_name', { name: 'Gulf Coast Line', reportingMark: 'GCL', kind: 'class1' });
    const unlisted = product({ factoryRoadNameId: ic.id });
    const second = buildCatalogSubmission(db, collectionId, { productIds: [unlisted.id] });
    expect(second.batch.items[0]?.facts.reportingMark).toBe('GCL');
    expect(second.batch.items[0]?.unlisted).toEqual([{ field: 'roadNameKey', text: 'Gulf Coast Line' }]);
    expect(second.roadMarks).toEqual({});
    // The record of what was sent has it too, so a rejected send can go again once the road's
    // mark is put right (Codex review of 1a4bac3).
    expect(second.sent[unlisted.id]?.reportingMark).toBe('GCL');
    const turnedDown = product({ factoryRoadNameId: ic.id, catalogNumber: '7' });
    markSentToCatalog(db, ctx, buildCatalogSubmission(db, collectionId, { productIds: [turnedDown.id] }), {
      p1: 's-gcl',
    });
    db.update(products).set({ catalogSendState: 'rejected' }).where(eq(products.id, turnedDown.id)).run();
    const codes = () => canSendToCatalog(db, collectionId, turnedDown.id).problems.map((x) => x.code);
    expect(codes()).toEqual(['rejected_unchanged']);
    updateReference(db, ctx, 'road_name', ic.id, { reportingMark: 'GCLX', version: ic.version });
    expect(codes()).toEqual([]);

    // A road made here and linked to the catalog later keeps its own mark, which may differ: sent.
    db.$client.prepare('update road_names set global_key = ? where id = ?').run('road:gcl', ic.id);
    expect(
      buildCatalogSubmission(db, collectionId, { productIds: [unlisted.id] }).batch.items[0]?.facts.reportingMark,
    ).toBe('GCLX');

    // A mark typed on the product always goes as typed.
    const lettered = product({ factoryRoadNameId: cn.id, factoryReportingMark: 'GATX' });
    expect(
      buildCatalogSubmission(db, collectionId, { productIds: [lettered.id] }).batch.items[0]?.facts.reportingMark,
    ).toBe('GATX');

    // A private road's mark never goes, nor shows as the road's own.
    const secret = product({ factoryRoadNameId: valley.id });
    const hidden = buildCatalogSubmission(db, collectionId, { productIds: [secret.id] });
    expect(hidden.batch.items[0]?.facts.reportingMark).toBeNull();
    expect(hidden.roadMarks).toEqual({});
    expect(JSON.stringify(hidden.batch)).not.toMatch(/WVLY/);

    // A listed road edited here may carry a mark the catalog's list lacks: sent too.
    updateReference(db, ctx, 'road_name', cn.id, { aliases: ['Canadian National Railway'], version: cn.version });
    const edited = buildCatalogSubmission(db, collectionId, { productIds: [listed.id] });
    expect(edited.batch.items[0]?.facts.reportingMark).toBe('CN');
    expect(edited.roadMarks).toEqual({});
    // The product's facts carry the mark a blank stands for, whatever the road's state (W41).
    expect(productFacts(db, collectionId, listed.id).facts.reportingMark).toBe('CN');
  });

  it('sends a release by quarter as its year, which the catalog takes (never claiming more)', () => {
    const { db, ctx, collectionId, product } = world();
    const p = product({ release: { on: '2025-04-01', precision: 'quarter' } });
    expect(buildCatalogSubmission(db, collectionId, { productIds: [p.id] }).batch.items[0]?.facts.release).toEqual({
      label: null,
      on: '2025-01-01',
      precision: 'year',
      msrpMinor: null,
      msrpCurrency: null,
    });
    // Turned down, then moved to another quarter of the same year: what goes is the same, so no retry.
    markSentToCatalog(db, ctx, buildCatalogSubmission(db, collectionId, { productIds: [p.id] }), { p1: 's' });
    db.update(products).set({ catalogSendState: 'rejected' }).where(eq(products.id, p.id)).run();
    const v = getProduct(db, collectionId, p.id).version;
    updateProduct(db, ctx, p.id, { version: v, release: { on: '2025-07-01', precision: 'quarter' } });
    expect(canSendToCatalog(db, collectionId, p.id).problems.map((x) => x.code)).toEqual(['rejected_unchanged']);
    const none = product({ catalogNumber: '9' });
    expect(
      buildCatalogSubmission(db, collectionId, { productIds: [none.id] }).batch.items[0]?.facts.release,
    ).toBeNull();
  });

  it('refuses the whole batch when one product cannot go', () => {
    const { db, collectionId, product } = world();
    const ok = product({});
    const bad = product({ catalogNumber: null });
    expect(() => buildCatalogSubmission(db, collectionId, { productIds: [ok.id, bad.id] })).toThrow(
      expect.objectContaining({
        code: 'validation_failed',
        details: expect.objectContaining({ problems: [expect.objectContaining({ productId: bad.id })] }),
      }),
    );
  });

  it('sends a pack with its new pieces as one group, pieces first, linked pieces by catalog id', () => {
    const { db, ctx, collectionId, product } = world();
    const a = product({ name: 'Hopper A', catalogNumber: '50005841' });
    const b = product({ name: 'Hopper B', catalogNumber: '50005842' });
    const linked = useCatalogProduct(db, ctx, catalogHopper);
    const pack = product({ name: '3-pack', catalogNumber: '50005899', piecesPerPack: 3 });
    setProductContents(db, ctx, pack.id, [
      { childProductId: a.id },
      { childProductId: linked.id },
      { childProductId: b.id, quantity: 1 },
    ]);
    const alone = product({ name: 'Single', catalogNumber: '50005850' });
    // A piece picked as well as its pack is sent once.
    const built = buildCatalogSubmission(db, collectionId, { productIds: [pack.id, a.id, alone.id] });
    const byName = Object.fromEntries(built.batch.items.map((p) => [p.facts.name, p]));
    expect(built.batch.items.map((p) => p.facts.name)).toEqual(['Hopper A', 'Hopper B', '3-pack', 'Single']);
    expect(byName['3-pack']?.facts.contents).toEqual([
      { ref: byName['Hopper A']?.ref, quantity: 1 },
      { productId: catalogHopper.id, quantity: 1 },
      { ref: byName['Hopper B']?.ref, quantity: 1 },
    ]);
    expect(byName.Single?.facts.contents).toEqual([]);
  });
});

describe('send state', () => {
  it('waits for review once sent, and a rejected product goes again only after a change', () => {
    const { db, ctx, collectionId, product } = world();
    const p = product({});
    const built = buildCatalogSubmission(db, collectionId, { productIds: [p.id] });
    markSentToCatalog(db, ctx, built, { p1: 'sub-1' }, 1000);
    const row = getProduct(db, collectionId, p.id);
    expect(row).toMatchObject({
      catalogSendState: 'submitted',
      catalogSendStateAt: 1000,
      catalogSubmissionId: 'sub-1',
      catalogSent: built.sent[p.id],
      version: p.version, // not a change to the product itself
    });
    expect(canSendToCatalog(db, collectionId, p.id).problems.map((x) => x.code)).toEqual(['waiting_for_review']);

    db.update(products).set({ catalogSendState: 'rejected' }).where(eq(products.id, p.id)).run();
    expect(canSendToCatalog(db, collectionId, p.id).problems.map((x) => x.code)).toEqual(['rejected_unchanged']);
    updateProduct(db, ctx, p.id, { version: row.version, factoryRoadNumber: '378212' });
    expect(canSendToCatalog(db, collectionId, p.id).ok).toBe(true);
  });

  it('lets a rejected pack go again when only its pieces or their quantities changed', () => {
    const { db, ctx, collectionId, product } = world();
    const piece = product({ name: 'Hopper A', catalogNumber: '50005841' });
    const pack = product({ name: '2-pack', catalogNumber: '50005899', piecesPerPack: 2 });
    setProductContents(db, ctx, pack.id, [{ childProductId: piece.id, quantity: 1 }]);
    const built = buildCatalogSubmission(db, collectionId, { productIds: [pack.id] });
    markSentToCatalog(db, ctx, built, { p1: 's-piece', p2: 's-pack' });
    db.update(products).set({ catalogSendState: 'rejected' }).run();
    const codes = (id: string) => canSendToCatalog(db, collectionId, id).problems.map((x) => x.code);
    expect(codes(pack.id)).toEqual(['rejected_unchanged']);
    expect(codes(piece.id)).toEqual(['rejected_unchanged']);
    setProductContents(db, ctx, pack.id, [{ childProductId: piece.id, quantity: 2 }]);
    expect(codes(pack.id)).toEqual([]);
    // Picking the unchanged piece as well doesn't stop the pack: it goes once, with the pack.
    const retry = buildCatalogSubmission(db, collectionId, { productIds: [pack.id, piece.id] });
    expect(retry.batch.items.map((i) => i.facts.name)).toEqual(['Hopper A', '2-pack']);
    expect(() => buildCatalogSubmission(db, collectionId, { productIds: [piece.id] })).toThrow();
    setProductContents(db, ctx, pack.id, [{ childProductId: piece.id, quantity: 1 }]);
    expect(codes(pack.id)).toEqual(['rejected_unchanged']);
    // A fix to a new piece sent with it counts for the pack too.
    updateProduct(db, ctx, piece.id, { version: getProduct(db, collectionId, piece.id).version, name: 'Hopper B' });
    expect(codes(pack.id)).toEqual([]);
  });

  it('keeps the pieces as they went with the pack, even after a piece is sent again on its own', () => {
    const { db, ctx, collectionId, product } = world();
    const piece = product({ name: 'Hopper A', catalogNumber: '50005841' });
    const pack = product({ name: '2-pack', catalogNumber: '50005899', piecesPerPack: 2 });
    setProductContents(db, ctx, pack.id, [{ childProductId: piece.id, quantity: 2 }]);
    markSentToCatalog(db, ctx, buildCatalogSubmission(db, collectionId, { productIds: [pack.id] }), {
      p1: 's-piece',
      p2: 's-pack',
    });
    db.update(products).set({ catalogSendState: 'rejected' }).run();
    // The piece is fixed and sent alone, and turned down too.
    updateProduct(db, ctx, piece.id, { version: getProduct(db, collectionId, piece.id).version, name: 'Hopper B' });
    markSentToCatalog(db, ctx, buildCatalogSubmission(db, collectionId, { productIds: [piece.id] }), { p1: 's-2' });
    db.update(products).set({ catalogSendState: 'rejected' }).where(eq(products.id, piece.id)).run();
    const codes = (id: string) => canSendToCatalog(db, collectionId, id).problems.map((x) => x.code);
    expect(codes(piece.id)).toEqual(['rejected_unchanged']);
    // The reviewer saw the pack with "Hopper A": with "Hopper B" it may go again.
    expect(codes(pack.id)).toEqual([]);
  });

  it('dismisses a product, refuses to dismiss one waiting or copied, and shows dismissed ones again', () => {
    const { db, ctx, collectionId, product } = world();
    const a = product({ catalogNumber: '1' });
    const b = product({ catalogNumber: '2' });
    const c = product({ catalogNumber: '3' });
    dismissCatalogSend(db, ctx, a.id);
    dismissCatalogSend(db, ctx, b.id);
    expect(getProduct(db, collectionId, a.id).catalogSendState).toBe('dismissed');
    // Dismissing only stops the asking: it can still be sent on purpose.
    expect(canSendToCatalog(db, collectionId, a.id).ok).toBe(true);
    expect(() => dismissCatalogSend(db, ctx, a.id)).toThrow(expect.objectContaining({ code: 'validation_failed' }));
    markSentToCatalog(db, ctx, buildCatalogSubmission(db, collectionId, { productIds: [c.id] }), { p1: 's' });
    expect(() => dismissCatalogSend(db, ctx, c.id)).toThrow(expect.objectContaining({ code: 'validation_failed' }));
    const copy = useCatalogProduct(db, ctx, catalogHopper);
    expect(() => dismissCatalogSend(db, ctx, copy.id)).toThrow(expect.objectContaining({ code: 'validation_failed' }));

    expect(showDismissedAgain(db, ctx, [a.id])).toBe(1);
    expect(getProduct(db, collectionId, a.id).catalogSendState).toBe('none');
    expect(getProduct(db, collectionId, b.id).catalogSendState).toBe('dismissed');
    expect(showDismissedAgain(db, ctx)).toBe(1);
    expect(getProduct(db, collectionId, b.id).catalogSendState).toBe('none');
    expect(showDismissedAgain(db, ctx, [])).toBe(0);
  });

  it('keeps a lookup answer for 7 days and forgets it when the product is saved', () => {
    const { db, ctx, collectionId, product } = world();
    const p = product({});
    recordCatalogLookup(db, collectionId, p.id, { found: false }, 10_000);
    const row = getProduct(db, collectionId, p.id);
    expect(row.version).toBe(p.version);
    expect(freshCatalogLookup(row, 10_000 + 6 * 86_400_000)).toEqual({ found: false });
    expect(freshCatalogLookup(row, 10_000 + 7 * 86_400_000)).toBeNull();
    updateProduct(db, ctx, p.id, { version: row.version, name: 'Covered hopper, CN' });
    expect(getProduct(db, collectionId, p.id)).toMatchObject({ catalogLookup: null, catalogLookupAt: null });
  });
});

describe('local_overrides on a product copied from the catalog', () => {
  it('records a changed catalog fact and takes it out when the value goes back', () => {
    const { db, ctx, collectionId } = world();
    const copy = useCatalogProduct(db, ctx, catalogHopper);
    // The copy itself (barcodes included) is in step with the catalog.
    expect(copy.localOverrides).toEqual([]);
    const changed = updateProduct(db, ctx, copy.id, { version: copy.version, factoryRoadNumber: '378212' }).product;
    expect(changed.localOverrides).toEqual(['roadNumber']);
    const more = updateProduct(db, ctx, copy.id, {
      version: changed.version,
      name: 'My name for it',
      description: 'Not a catalog fact',
    }).product;
    expect(more.localOverrides).toEqual(['name', 'roadNumber']);
    const back = updateProduct(db, ctx, copy.id, { version: more.version, factoryRoadNumber: '378211' }).product;
    expect(back.localOverrides).toEqual(['name']);
    addIdentifier(db, ctx, copy.id, { kind: 'ean', value: '4006381333931' });
    expect(getProduct(db, collectionId, copy.id).localOverrides).toEqual(['identifiers', 'name']);
  });

  it('never counts a change made through a modification', () => {
    const { db, ctx, collectionId, cn } = world();
    const copy = useCatalogProduct(db, ctx, catalogHopper);
    const item = createItem(db, ctx, {
      category: 'rolling_stock',
      productId: copy.id,
      currentRoadNameId: cn.id,
      currentRoadNumber: '378211',
    });
    addModification(db, ctx, [item.id], { kind: 'renumber', changes: { currentRoadNumber: '5000' } });
    expect(getProduct(db, collectionId, copy.id).localOverrides).toEqual([]);
  });

  it('can only add overrides on a copy made before the catalog’s facts were kept', () => {
    const { db, ctx, collectionId } = world();
    const copy = useCatalogProduct(db, ctx, catalogHopper);
    db.update(products).set({ communityFacts: null }).where(eq(products.id, copy.id)).run();
    const v = getProduct(db, collectionId, copy.id).version;
    const changed = updateProduct(db, ctx, copy.id, { version: v, factoryRoadNumber: '1' }).product;
    const back = updateProduct(db, ctx, copy.id, { version: changed.version, factoryRoadNumber: '378211' }).product;
    expect(back.localOverrides).toEqual(['roadNumber']);
    expect(suggestedCorrections(db, collectionId, copy.id)).toEqual([]);
  });

  it('leaves a product the collection made alone', () => {
    const { db, ctx, product } = world();
    const p = product({});
    expect(updateProduct(db, ctx, p.id, { version: p.version, name: 'Renamed' }).product.localOverrides).toEqual([]);
  });
});

describe('suggested corrections and their dismissal', () => {
  it('offers changed facts, remembers a dismissal per field and value, and never offers clearing the maker', () => {
    const { db, ctx, collectionId } = world();
    const copy = useCatalogProduct(db, ctx, catalogHopper);
    let v = updateProduct(db, ctx, copy.id, { version: copy.version, factoryRoadNumber: '1243' }).product.version;
    expect(suggestedCorrections(db, collectionId, copy.id)).toEqual([
      { field: 'roadNumber', catalog: '378211', mine: '1243' },
    ]);
    dismissCorrection(db, ctx, copy.id, 'roadNumber');
    dismissCorrection(db, ctx, copy.id, 'roadNumber'); // twice is fine
    expect(suggestedCorrections(db, collectionId, copy.id)).toEqual([]);
    v = updateProduct(db, ctx, copy.id, { version: v, factoryRoadNumber: '1244' }).product.version;
    expect(suggestedCorrections(db, collectionId, copy.id)).toEqual([
      { field: 'roadNumber', catalog: '378211', mine: '1244' },
    ]);
    updateProduct(db, ctx, copy.id, { version: v, manufacturerId: null, catalogNumber: null });
    expect(suggestedCorrections(db, collectionId, copy.id).map((c) => c.field)).toEqual(['roadNumber']);
  });

  it('refuses to dismiss what isn’t a fact, or on a product the collection made', () => {
    const { db, ctx, product } = world();
    const copy = useCatalogProduct(db, ctx, catalogHopper);
    expect(() => dismissCorrection(db, ctx, copy.id, 'description')).toThrow(
      expect.objectContaining({ code: 'validation_failed' }),
    );
    expect(() => dismissCorrection(db, ctx, product({}).id, 'name')).toThrow(
      expect.objectContaining({ code: 'validation_failed' }),
    );
  });
});

describe('after approval: sent / now / published', () => {
  const base = (over: Partial<CatalogFacts> = {}): CatalogFacts => ({
    category: 'rolling_stock',
    manufacturerKey: 'mfr:atlas',
    productLineKey: null,
    catalogNumber: '50005840',
    scaleKey: 'scale:n',
    name: 'Covered hopper',
    roadNameKey: 'road:cn',
    roadNumber: '378211',
    reportingMark: null,
    paintScheme: null,
    carTypeKey: null,
    prototypeModelKey: null,
    trackSystemKey: null,
    piecesPerPack: 1,
    isKit: false,
    inSetOnly: false,
    releaseLabel: null,
    release: null,
    msrp: { minor: 2995, currency: 'USD' },
    attributes: { length_scale_ft: 54 },
    identifiers: [],
    unlisted: {},
    ...over,
  });

  it('tells in step, the reviewer’s change, the person’s change and both apart', () => {
    const sent = base({ carTypeKey: null, unlisted: { carTypeKey: 'Ore jenny' } });
    const now = base({
      name: 'Covered hopper (mine)', // changed here after sending
      roadNumber: '378212', // changed here and by the reviewer
      carTypeKey: null,
      unlisted: { carTypeKey: 'Ore jenny' },
      attributes: { length_scale_ft: 54 },
    });
    const published = base({
      roadNumber: '378213',
      scaleKey: 'scale:n',
      carTypeKey: 'car_type:ore-car', // the maintainer added the entry
      msrp: { currency: 'USD', minor: 2995 }, // same value, keys in another order
    });
    expect(compareAfterApproval(sent, now, published).map((f) => [f.field, f.outcome])).toEqual([
      ['name', 'local_changed'],
      ['roadNumber', 'both_changed'],
      ['carTypeKey', 'reviewer_changed'],
    ]);
    expect(compareAfterApproval(sent, now, published)[2]).toMatchObject({
      sent: { unlisted: 'Ore jenny' },
      published: 'car_type:ore-car',
    });
  });

  it('counts a field the reviewer says they corrected, unless the product already holds the result', () => {
    const sent = base();
    const now = base({ name: 'Other' });
    const published = base();
    expect(compareAfterApproval(sent, now, published, ['name'])).toEqual([
      expect.objectContaining({ field: 'name', outcome: 'both_changed' }),
    ]);
    expect(compareAfterApproval(sent, sent, published, ['name'])).toEqual([]);
  });

  it('after a correction, a fact changed here but not suggested stays the person’s (design review D3)', () => {
    // What a correction keeps as sent: the catalog's facts as they were, with the corrected one.
    const catalogThen = base();
    const sent = base({ name: 'Covered hopper, 3-bay' });
    // Also changed here, but not suggested: the road number.
    const now = base({ name: 'Covered hopper, 3-bay', roadNumber: '378299' });
    // Approved as suggested, nothing else changed in the catalog: only the person's own change
    // differs, and it isn't the reviewer's, so it's never offered as Use the catalog's.
    expect(compareAfterApproval(sent, now, sent, ['name']).map((f) => [f.field, f.outcome])).toEqual([
      ['roadNumber', 'local_changed'],
    ]);
    // Someone else's correction changed the road number in the catalog meanwhile: both changed.
    const published = base({ name: 'Covered hopper, 3-bay', roadNumber: '378213' });
    expect(catalogThen.roadNumber).not.toBe(published.roadNumber);
    expect(compareAfterApproval(sent, now, published, ['name']).map((f) => [f.field, f.outcome])).toEqual([
      ['roadNumber', 'both_changed'],
    ]);
  });

  it('an untouched release by quarter is in step with the year it went as (review C10)', () => {
    const now = base({ release: { on: '2025-04-01', precision: 'quarter' } });
    const sent = base({ release: { on: '2025-01-01', precision: 'year' } });
    expect(compareAfterApproval(sent, now, sent)).toEqual([]);
  });

  it('reads the facts of a product the same way it reads them for sending', () => {
    const { db, ctx, collectionId } = world();
    const copy = useCatalogProduct(db, ctx, catalogHopper);
    const product = getProduct(db, collectionId, copy.id);
    const now = productFacts(db, collectionId, copy.id).facts;
    // A blank mark reads as its road's own on both sides (W41).
    const published = withRoadMark(db, collectionId, product, product.communityFacts as unknown as CatalogFacts);
    expect(compareAfterApproval(now, now, published)).toEqual([]);
  });
});
