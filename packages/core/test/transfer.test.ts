import {
  attachmentLinks,
  collections,
  items,
  memberships,
  productContents,
  productIdentifiers,
} from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { CoreError } from '../src/errors.ts';
import {
  addModification,
  addValuation,
  applyTransferPackage,
  buildTransferPackage,
  createItem,
  createOrder,
  createPack,
  createProduct,
  createReference,
  getItem,
  INCLUDE_ALL,
  itemCost,
  itemHistory,
  linkAttachment,
  listItems,
  listReference,
  listTrash,
  listValuations,
  parseTransferPackage,
  recordTrackMovement,
  registerAttachment,
  transferItems,
  transferProblems,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

/** A second collection the same person can edit (e.g. the club's). */
function withClub() {
  const t = setup();
  const club = t.db
    .insert(collections)
    .values({ name: 'Club Layout', baseCurrency: 'USD', createdBy: t.userId })
    .returning()
    .get();
  t.db.insert(memberships).values({ collectionId: club.id, userId: t.userId, role: 'editor' }).run();
  const clubCtx = { collectionId: club.id, actor: t.ctx.actor };
  return { ...t, club, clubCtx };
}

function locoWithEverything(t: ReturnType<typeof withClub>) {
  const kato = createReference(t.db, t.ctx, 'manufacturer', { name: 'Kato' });
  const ns = createReference(t.db, t.ctx, 'road_name', {
    name: 'Norfolk Southern',
    kind: 'class1',
    reportingMark: 'NS',
  });
  const shelf = createReference(t.db, t.ctx, 'location', { name: 'Shelf A', kind: 'storage' });
  const product = createProduct(t.db, t.ctx, {
    category: 'locomotive',
    name: 'SD70ACe',
    manufacturerId: kato.id,
    catalogNumber: '176-8501',
  }).product;
  const loco = createItem(t.db, t.ctx, {
    productId: product.id,
    status: 'owned',
    deliveredRoadNameId: ns.id,
    deliveredRoadNumber: '01000',
    currentRoadNameId: ns.id,
    currentRoadNumber: '01000',
    locationId: shelf.id,
    serialNumber: 'SN-1',
    pricePaid: { amountMinor: 24999, currency: 'USD' },
    costStatus: 'paid',
    locomotive: { dccStatus: 'dcc_sound' },
  });
  addValuation(t.db, t.ctx, loco.id, { kind: 'replacement', amountMinor: 26000, asOfOn: '2026-11-01', source: 'msrp' });
  addModification(t.db, t.ctx, [loco.id], { kind: 'weathering' });
  const photo = registerAttachment(t.db, t.ctx, {
    sha256: 'a'.repeat(64),
    sizeBytes: 100,
    mimeType: 'image/jpeg',
    originalFilename: 'loco.jpg',
    widthPx: 10,
    heightPx: 10,
    hasThumbnail: true,
    metadataStripped: true,
  });
  linkAttachment(t.db, t.ctx, photo.id, { target: 'item', targetId: loco.id });
  return { loco, kato, ns };
}

describe('moving items to another collection', () => {
  it('moves an item with everything, matching lists by name, and trashes the original', () => {
    const t = withClub();
    const { loco } = locoWithEverything(t);
    // The club already has Kato; Norfolk Southern and Shelf A get created there.
    const clubKato = createReference(t.db, t.clubCtx, 'manufacturer', { name: 'Kato' });

    const result = transferItems(t.db, t.ctx, t.clubCtx, [loco.id], { mode: 'move', include: INCLUDE_ALL });
    expect(result.itemIds).toHaveLength(1);
    const moved = getItem(t.db, t.club.id, result.itemIds[0] as string);
    expect(moved).toMatchObject({
      status: 'owned',
      currentRoadNumber: '01000',
      serialNumber: 'SN-1',
      pricePaidMinor: 24999,
      locomotive: { dccStatus: 'dcc_sound' },
    });
    expect(listReference(t.db, t.club.id, 'manufacturer').map((m) => m.id)).toContain(clubKato.id);
    expect(listReference(t.db, t.club.id, 'road_name').map((r) => r.name)).toContain('Norfolk Southern');
    expect(listValuations(t.db, t.club.id, moved.id)).toHaveLength(1);
    expect(itemCost(t.db, t.club.id, moved.id).totalMinor).toBe(24999);
    // The original is in this collection's trash, restorable.
    expect(listTrash(t.db, t.collectionId).map((e) => e.id)).toEqual([loco.id]);
  });

  it('gives away: the original stays as Given away, and the copy is a gift without the price if asked', () => {
    const t = withClub();
    const { loco } = locoWithEverything(t);
    const result = transferItems(t.db, t.ctx, t.clubCtx, [loco.id], {
      mode: 'give_away',
      include: { ...INCLUDE_ALL, paid: false },
    });
    expect(getItem(t.db, t.collectionId, loco.id).status).toBe('given_away');
    const copy = getItem(t.db, t.club.id, result.itemIds[0] as string);
    expect(copy).toMatchObject({ acquisitionType: 'gift', costStatus: 'gift', pricePaidMinor: null });
    expect(itemHistory(t.db, t.club.id, copy.id).at(-1)?.title).toMatch(/^Given by Test Collection \(as owned\)/);
  });

  it('moves a set with its items, and refuses one item out of a set', () => {
    const t = withClub();
    const { pack, children } = createPack(t.db, t.ctx, {
      category: 'rolling_stock',
      name: '3-pack',
      status: 'owned',
      children: [{ category: 'rolling_stock', name: 'Hopper', quantity: 3 }],
    });
    expect(() =>
      transferItems(t.db, t.ctx, t.clubCtx, [children[0]?.id ?? ''], { mode: 'move', include: INCLUDE_ALL }),
    ).toThrow(/Move the whole set/);
    expect(transferProblems(t.db, t.collectionId, [children[0]?.id ?? ''], 'move')).toEqual([
      'That item is part of a set. Move the whole set instead.',
    ]);
    const result = transferItems(t.db, t.ctx, t.clubCtx, [pack.id], { mode: 'move', include: INCLUDE_ALL });
    expect(result.itemIds).toHaveLength(4);
    const clubItems = listItems(t.db, t.club.id);
    const newPack = clubItems.find((i) => i.role === 'pack');
    expect(clubItems.filter((i) => i.partOfItemId === newPack?.id)).toHaveLength(3);
  });

  it("won't move an item that's on an order here, but can give it away", () => {
    const t = withClub();
    const car = createItem(t.db, t.ctx, { category: 'rolling_stock', name: 'Boxcar', status: 'owned' });
    createOrder(t.db, t.ctx, {
      orderNumber: 'A-1',
      orderedOn: '2026-11-01',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: car.id, unitPriceMinor: 3000 }],
    });
    expect(() => transferItems(t.db, t.ctx, t.clubCtx, [car.id], { mode: 'move', include: INCLUDE_ALL })).toThrow(
      /on order #A-1/,
    );
    const given = transferItems(t.db, t.ctx, t.clubCtx, [car.id], { mode: 'give_away', include: INCLUDE_ALL });
    // The price from the order travels as the copy's own price.
    expect(getItem(t.db, t.club.id, given.itemIds[0] as string).pricePaidMinor).toBe(3000);
  });
});

describe('items files for another install', () => {
  it('round-trips through JSON into a fresh collection, photos only when their file is there', () => {
    const t = withClub();
    const { loco } = locoWithEverything(t);
    const pkg = parseTransferPackage(
      JSON.parse(
        JSON.stringify(buildTransferPackage(t.db, t.collectionId, [loco.id], { mode: 'copy', include: INCLUDE_ALL })),
      ),
    );
    expect(pkg.files.map((f) => f.sha256)).toEqual(['a'.repeat(64)]);
    const other = setup();
    const result = applyTransferPackage(other.db, other.ctx, pkg, () => null);
    expect(getItem(other.db, other.collectionId, result.itemIds[0] as string)).toMatchObject({
      currentRoadNumber: '01000',
    });
    expect(() => parseTransferPackage({ format: 'something-else' })).toThrow(/isn't a RailTally items file/);
  });

  it('refuses a file with one item id twice, or a set piece before its set (Codex adversarial review 2026-12-09, batch 4)', () => {
    const t = withClub();
    const loco = createItem(t.db, t.ctx, { category: 'locomotive', name: 'GP38-2', status: 'owned' });
    const fresh = () =>
      parseTransferPackage(
        JSON.parse(
          JSON.stringify(buildTransferPackage(t.db, t.collectionId, [loco.id], { mode: 'copy', include: INCLUDE_ALL })),
        ),
      );
    const twice = fresh();
    twice.items.push(structuredClone(twice.items[0] as (typeof twice.items)[number]));
    const other = setup();
    expect(() => applyTransferPackage(other.db, other.ctx, twice, () => null)).toThrow(/item 2/i);
    const orphan = fresh();
    (orphan.items[0] as { row: Record<string, unknown> }).row.partOfItemId = '0190a0b0-0000-7000-8000-00000000dead';
    expect(() => applyTransferPackage(other.db, other.ctx, orphan, () => null)).toThrow(CoreError);
    expect(listItems(other.db, other.collectionId)).toEqual([]);
  });

  it('keeps a decoder mounted in its loco whatever order the package lists them (L2 review C8)', () => {
    const t = withClub();
    const loco = createItem(t.db, t.ctx, { category: 'locomotive', name: 'GP38-2', status: 'owned' });
    const decoder = createItem(t.db, t.ctx, {
      category: 'electronics',
      name: 'Sound decoder',
      status: 'owned',
      mountedOnItemId: loco.id,
    });
    const pkg = parseTransferPackage(
      JSON.parse(
        JSON.stringify(
          buildTransferPackage(t.db, t.collectionId, [loco.id, decoder.id], { mode: 'copy', include: INCLUDE_ALL }),
        ),
      ),
    );
    // The decoder first, as SQLite may return it.
    pkg.items.sort((a) => (a.sourceId === decoder.id ? -1 : 1));
    expect(pkg.items[0]?.sourceId).toBe(decoder.id);
    const other = setup();
    const result = applyTransferPackage(other.db, other.ctx, pkg, () => null);
    const copies = result.itemIds.map((id) => getItem(other.db, other.collectionId, id));
    const newLoco = copies.find((c) => c.category === 'locomotive');
    const newDecoder = copies.find((c) => c.category === 'electronics');
    expect(newDecoder?.mountedOnItemId).toBe(newLoco?.id);
  });

  it('never takes ids, trash or ownership from a file, and checks its shape (L2 review A3)', () => {
    const t = withClub();
    const { loco } = locoWithEverything(t);
    const pkg = JSON.parse(
      JSON.stringify(buildTransferPackage(t.db, t.collectionId, [loco.id], { mode: 'copy', include: INCLUDE_ALL })),
    );
    const other = setup();
    const theirs = createItem(other.db, other.ctx, { category: 'accessory', name: 'Already here', status: 'owned' });
    // A hand-edited file: someone else's id, straight into the trash, owned by a stranger.
    Object.assign(pkg.items[0].row, {
      id: theirs.id,
      deletedAt: 1,
      ownerMemberId: 'not-a-member',
      createdBy: 'not-a-user',
      version: 99,
    });
    pkg.items[0].details.locomotive.itemId = theirs.id;
    pkg.items[0].events.push({
      id: theirs.id,
      kind: 'status',
      toStatus: 'owned',
      occurredAt: 1,
      actorUserId: 'not-a-user',
    });
    pkg.items[0].valuations[0].id = theirs.id;
    pkg.items[0].modifications[0].performedByMemberId = 'not-a-member';
    // The file claims its photo was stripped and may be shared; this install says otherwise.
    pkg.items[0].photos[0].isShareable = true;
    const parsed = parseTransferPackage(pkg);
    const result = applyTransferPackage(other.db, other.ctx, parsed, (sha) => ({
      ...(parsed.files.find((f) => f.sha256 === sha) as (typeof parsed.files)[number]),
      metadataStripped: false,
    }));
    const copy = getItem(other.db, other.collectionId, result.itemIds[0] as string);
    expect(copy.id).not.toBe(theirs.id);
    expect(copy).toMatchObject({ deletedAt: null, ownerMemberId: null, version: 1 });
    expect(copy.locomotive).toMatchObject({ dccStatus: 'dcc_sound' });
    expect(getItem(other.db, other.collectionId, theirs.id).name).toBe('Already here');
    expect(listTrash(other.db, other.collectionId)).toEqual([]);
    const links = other.db.select().from(attachmentLinks).all();
    expect(links.map((l) => l.isShareable)).toEqual([false]);

    // Shape checks: a row that isn't an object, a photo link without a real sha256.
    const broken = JSON.parse(JSON.stringify(pkg));
    broken.items[0].row = 'nope';
    expect(() => parseTransferPackage(broken)).toThrow(/isn't a RailTally items file/);
    const badLink = JSON.parse(JSON.stringify(pkg));
    badLink.items[0].photos[0].sha256 = '../../etc/passwd';
    expect(() => parseTransferPackage(badLink)).toThrow(/isn't a RailTally items file/);
  });
});

describe('rows in a file are checked like a normal create (Codex review 2026-12-08 #13)', () => {
  /** A copy package of the loco (and a track lot), as JSON from a file. */
  function fileOf(t: ReturnType<typeof withClub>) {
    const { loco } = locoWithEverything(t);
    const straight = createProduct(t.db, t.ctx, { category: 'track', name: 'Straight', piecesPerPack: 4 }).product;
    const lot = createItem(t.db, t.ctx, { productId: straight.id, trackingMode: 'lot', status: 'owned' });
    recordTrackMovement(t.db, t.ctx, lot.id, {
      occurredOn: '2026-01-01',
      to: { bucket: 'loose' },
      pieces: 40,
      reason: 'purchase',
    });
    recordTrackMovement(t.db, t.ctx, lot.id, {
      occurredOn: '2026-02-01',
      from: { bucket: 'loose' },
      pieces: 10,
      reason: 'damage',
    });
    const pkg = JSON.parse(
      JSON.stringify(
        buildTransferPackage(t.db, t.collectionId, [loco.id, lot.id], { mode: 'copy', include: INCLUDE_ALL }),
      ),
    );
    const at = (id: string) => pkg.items.findIndex((i: { sourceId: string }) => i.sourceId === id);
    return { pkg, locoAt: at(loco.id), lotAt: at(lot.id) };
  }
  function refusal(pkg: unknown): { key: string | undefined; fields: unknown } {
    const other = setup();
    try {
      applyTransferPackage(other.db, other.ctx, parseTransferPackage(pkg), () => null);
    } catch (e) {
      // Nothing was written.
      expect(other.db.select().from(items).all()).toEqual([]);
      if (e instanceof CoreError) return { key: e.messageKey, fields: e.details?.fields };
      throw e;
    }
    throw new Error('the file was accepted');
  }

  it('a clean file still goes in, track lot and all', () => {
    const t = withClub();
    const { pkg, lotAt } = fileOf(t);
    const other = setup();
    const result = applyTransferPackage(other.db, other.ctx, parseTransferPackage(pkg), () => null);
    expect(result.itemIds).toHaveLength(2);
    expect(pkg.items[lotAt].movements).toHaveLength(2);
  });

  it('refuses a preordered track lot from an older file (review C6)', () => {
    const t = withClub();
    const { pkg, lotAt } = fileOf(t);
    pkg.items[lotAt].row.status = 'preordered';
    expect(refusal(pkg)).toEqual({ key: 'transfer.badItemInFile', fields: { 'row.status': ['invalid'] } });
  });

  it('refuses fractional or negative money and an amount without its currency', () => {
    const t = withClub();
    const { pkg, locoAt } = fileOf(t);
    const fractional = structuredClone(pkg);
    fractional.items[locoAt].row.pricePaidMinor = 249.99;
    expect(refusal(fractional)).toEqual({
      key: 'transfer.badItemInFile',
      fields: { 'row.pricePaid.amountMinor': [expect.any(String)] },
    });
    const noCurrency = structuredClone(pkg);
    noCurrency.items[locoAt].row.pricePaidCurrency = null;
    expect(refusal(noCurrency).key).toBe('transfer.badItemInFile');
    const negativeValue = structuredClone(pkg);
    negativeValue.items[locoAt].valuations[0].amountMinor = -5;
    expect(Object.keys(refusal(negativeValue).fields as object)).toEqual(['valuations.0.amountMinor']);
  });

  it('works out road number and barcode *_norm values itself instead of taking them from the file', () => {
    const t = withClub();
    const { pkg, locoAt } = fileOf(t);
    pkg.items[locoAt].row.currentRoadNumberNorm = 'hacked';
    pkg.items[locoAt].row.deliveredRoadNumberNorm = '';
    const productId = pkg.items[locoAt].row.productId;
    pkg.products[productId].catalogNumberNorm = 'nothing-like-it';
    pkg.products[productId].identifiers.push({ kind: 'upc', value: '0 12345 67890 5', valueNorm: 'hacked' });
    const other = setup();
    const result = applyTransferPackage(other.db, other.ctx, parseTransferPackage(pkg), () => null);
    const row = other.db
      .select()
      .from(items)
      .all()
      .find((i) => result.itemIds.includes(i.id) && i.category === 'locomotive');
    expect(row).toMatchObject({ currentRoadNumberNorm: '01000', deliveredRoadNumberNorm: '01000' });
    expect(
      other.db
        .select()
        .from(productIdentifiers)
        .all()
        .map((i) => i.valueNorm),
    ).toEqual(['00012345678905']);
  });

  it('refuses track movements that take more pieces out than came in, or nonsense pieces', () => {
    const t = withClub();
    const { pkg, lotAt } = fileOf(t);
    const below = structuredClone(pkg);
    below.items[lotAt].movements[1].pieces = 50;
    expect(refusal(below).key).toBe('transfer.trackGoesBelowZero');
    const negative = structuredClone(pkg);
    negative.items[lotAt].movements[0].pieces = -40;
    expect(Object.keys(refusal(negative).fields as object)).toEqual(['movements.0.pieces']);
  });

  it('takes a backdated removal and pack-sized counts the track page allowed (Codex review of 5bc2c2a)', () => {
    const t = withClub();
    const crate = createProduct(t.db, t.ctx, { category: 'track', name: 'Crate', piecesPerPack: 60 }).product;
    const lot = createItem(t.db, t.ctx, { productId: crate.id, trackingMode: 'lot', status: 'owned' });
    recordTrackMovement(t.db, t.ctx, lot.id, {
      occurredOn: '2026-02-01',
      to: { bucket: 'sealed' },
      packs: 20_000,
      reason: 'purchase',
    });
    recordTrackMovement(t.db, t.ctx, lot.id, {
      occurredOn: '2026-01-15',
      from: { bucket: 'sealed' },
      packs: 1,
      reason: 'damage',
    });
    const pkg = JSON.parse(
      JSON.stringify(buildTransferPackage(t.db, t.collectionId, [lot.id], { mode: 'copy', include: INCLUDE_ALL })),
    );
    // Recording order in new files; an older file may list them by date, removal first.
    expect(pkg.items[0].movements.map((m: { reason: string }) => m.reason)).toEqual(['purchase', 'damage']);
    pkg.items[0].movements.reverse();
    const other = setup();
    expect(applyTransferPackage(other.db, other.ctx, parseTransferPackage(pkg), () => null).itemIds).toHaveLength(1);
  });

  it("takes a lot whose product's pack size was corrected after its packs were recorded (Codex review of 3c21e77)", () => {
    const t = withClub();
    const box = createProduct(t.db, t.ctx, { category: 'track', name: 'Box', piecesPerPack: 3 }).product;
    const lot = createItem(t.db, t.ctx, { productId: box.id, trackingMode: 'lot', status: 'owned' });
    for (const on of ['2026-01-01', '2026-01-02']) {
      recordTrackMovement(t.db, t.ctx, lot.id, {
        occurredOn: on,
        to: { bucket: 'sealed' },
        packs: 1,
        reason: 'purchase',
      });
    }
    const pkg = JSON.parse(
      JSON.stringify(buildTransferPackage(t.db, t.collectionId, [lot.id], { mode: 'copy', include: INCLUDE_ALL })),
    );
    // Corrected to 2 a pack: each receipt of 3 no longer is whole packs, but the 6 at the end are.
    pkg.products[box.id].piecesPerPack = 2;
    const other = setup();
    expect(applyTransferPackage(other.db, other.ctx, parseTransferPackage(pkg), () => null).itemIds).toHaveLength(1);
  });

  it('sends what counted track cost on every order, never adding two currencies (review C5)', () => {
    const t = withClub();
    const box = createProduct(t.db, t.ctx, { category: 'track', name: 'Box', piecesPerPack: 1 }).product;
    const lot = createItem(t.db, t.ctx, { productId: box.id, trackingMode: 'lot', status: 'owned' });
    const buy = (currency: string, unitPriceMinor: number, extra: Record<string, unknown> = {}) =>
      createOrder(t.db, t.ctx, {
        orderedOn: '2026-01-01',
        currency,
        status: 'complete',
        ...extra,
        lines: [{ kind: 'item', itemId: lot.id, quantity: 1, unitPriceMinor }],
      });
    const paid = () =>
      buildTransferPackage(t.db, t.collectionId, [lot.id], { mode: 'copy', include: INCLUDE_ALL }).items[0]?.row;
    buy('USD', 2000);
    // A price typed before orders brought track counts too.
    t.db.update(items).set({ pricePaidMinor: 1000, pricePaidCurrency: 'USD' }).where(eq(items.id, lot.id)).run();
    expect(paid()).toMatchObject({ pricePaidMinor: 3000, pricePaidCurrency: 'USD' });
    // A yen order: the base-currency total, never ¥ and $ added together.
    buy('JPY', 1000, { fxRateToBase: 0.01 });
    expect(paid()).toMatchObject({ pricePaidMinor: 4000, pricePaidCurrency: 'USD' });
  });

  it('sends the cost as unknown when a lot’s orders can’t be totalled (Codex review F4)', () => {
    const t = withClub();
    const box = createProduct(t.db, t.ctx, { category: 'track', name: 'Box', piecesPerPack: 1 }).product;
    const lot = createItem(t.db, t.ctx, { productId: box.id, trackingMode: 'lot', status: 'owned' });
    t.db.update(items).set({ pricePaidMinor: 1000, pricePaidCurrency: 'USD' }).where(eq(items.id, lot.id)).run();
    // A yen order with no exchange rate anywhere.
    createOrder(t.db, t.ctx, {
      orderedOn: '2026-01-01',
      currency: 'JPY',
      status: 'complete',
      lines: [{ kind: 'item', itemId: lot.id, quantity: 1, unitPriceMinor: 1000 }],
    });
    const pkg = buildTransferPackage(t.db, t.collectionId, [lot.id], { mode: 'copy', include: INCLUDE_ALL });
    expect(pkg.items[0]?.row).toMatchObject({ pricePaidMinor: null, pricePaidCurrency: null, costStatus: 'unknown' });
    // The receiver takes it.
    const other = setup();
    const result = applyTransferPackage(
      other.db,
      other.ctx,
      parseTransferPackage(JSON.parse(JSON.stringify(pkg))),
      () => null,
    );
    expect(getItem(other.db, other.collectionId, result.itemIds[0] as string)).toMatchObject({
      pricePaidMinor: null,
      costStatus: 'unknown',
    });
  });

  it('keeps a catalog set in its saved order', () => {
    const t = withClub();
    const { pkg, locoAt } = fileOf(t);
    const productId = pkg.items[locoAt].row.productId as string;
    const lotProduct = pkg.items.find((i: { row: { trackingMode: string } }) => i.row.trackingMode === 'lot').row
      .productId as string;
    const kit = createProduct(t.db, t.ctx, { category: 'track', name: 'Extra', piecesPerPack: 1 }).product;
    pkg.products[kit.id] = {
      ...pkg.products[lotProduct],
      name: 'Extra',
      catalogNumberRaw: null,
      identifiers: [],
      contents: [],
    };
    // Listed backwards, positions say lot product first.
    pkg.products[productId].contents = [
      { childProductId: kit.id, quantity: 1, position: 1 },
      { childProductId: lotProduct, quantity: 2, position: 0 },
    ];
    const other = setup();
    applyTransferPackage(other.db, other.ctx, parseTransferPackage(pkg), () => null);
    const rows = other.db.select().from(productContents).orderBy(productContents.position).all();
    expect(rows.map((r) => r.quantity)).toEqual([2, 1]);
  });

  it('refuses part of a pack in the sealed bucket, and a movement the track page would refuse', () => {
    const t = withClub();
    const { pkg, lotAt } = fileOf(t);
    const partPack = structuredClone(pkg);
    partPack.items[lotAt].movements.push({
      occurredOn: '2026-03-01',
      fromBucket: null,
      toBucket: 'sealed',
      pieces: 1,
      reason: 'purchase',
    });
    expect(Object.keys(refusal(partPack).fields as object)).toEqual(['movements']);
    const fromNowhere = structuredClone(pkg);
    fromNowhere.items[lotAt].movements.push({
      occurredOn: '2026-03-01',
      fromBucket: null,
      toBucket: 'loose',
      pieces: 1,
      reason: 'sell',
    });
    expect(Object.keys(refusal(fromNowhere).fields as object)).toEqual(['movements.2']);
  });

  it('checks catalog entries like createProduct, and their contents for loops (Antigravity review of 5bc2c2a)', () => {
    const t = withClub();
    const { pkg, locoAt } = fileOf(t);
    const productId = pkg.items[locoAt].row.productId as string;
    const badName = structuredClone(pkg);
    badName.products[productId].name = { bad: 1 };
    badName.products[productId].catalogNumberRaw = null;
    expect(refusal(badName)).toMatchObject({ key: 'transfer.badProductInFile' });
    const halfMsrp = structuredClone(pkg);
    halfMsrp.products[productId].msrpMinor = 24999;
    halfMsrp.products[productId].msrpCurrency = null;
    expect(refusal(halfMsrp).key).toBe('transfer.badProductInFile');
    const self = structuredClone(pkg);
    self.products[productId].contents = [{ childProductId: productId, quantity: 1, position: 0 }];
    expect(refusal(self).key).toBe('products.productCannotContainItself');
    // A loop through two entries: P contains Q, Q contains P.
    const loop = structuredClone(pkg);
    const lotProduct = loop.items.find((i: { row: { trackingMode: string } }) => i.row.trackingMode === 'lot').row
      .productId as string;
    loop.products[productId].contents = [{ childProductId: lotProduct, quantity: 1, position: 0 }];
    loop.products[lotProduct].contents = [{ childProductId: productId, quantity: 1, position: 0 }];
    expect(refusal(loop).key).toBe('products.wouldMakePackContain');
  });

  it("refuses a status change without its new status, pieces on an item that isn't a lot, and other createItem rules", () => {
    const t = withClub();
    const { pkg, locoAt } = fileOf(t);
    const event = structuredClone(pkg);
    event.items[locoAt].events.push({ kind: 'status', toStatus: null, occurredAt: 1000 });
    expect(Object.keys(refusal(event).fields as object)[0]).toMatch(/^events\.\d+\.toStatus$/);
    const unitPieces = structuredClone(pkg);
    unitPieces.items[locoAt].movements = [
      { occurredOn: '2026-01-01', toBucket: 'loose', pieces: 1, reason: 'purchase' },
    ];
    expect(Object.keys(refusal(unitPieces).fields as object)).toEqual(['movements']);
    const packDetails = structuredClone(pkg);
    packDetails.items[locoAt].row.role = 'pack';
    expect(Object.keys(refusal(packDetails).fields as object)[0]).toMatch(/^details\./);
    const wrongCategory = structuredClone(pkg);
    wrongCategory.items[locoAt].row.category = 'structure';
    wrongCategory.items[locoAt].details = {};
    expect(Object.keys(refusal(wrongCategory).fields as object)).toEqual(['row.productId']);
    const selfMount = structuredClone(pkg);
    selfMount.items[locoAt].row.mountedOnItemId = selfMount.items[locoAt].sourceId;
    expect(Object.keys(refusal(selfMount).fields as object)).toEqual(['row.mountedOnItemId']);
  });

  it('refuses a made-up date, a status without its rules, and details the category has none of', () => {
    const t = withClub();
    const { pkg, locoAt } = fileOf(t);
    const badDate = structuredClone(pkg);
    badDate.items[locoAt].row.acquiredOn = '2026-02-30';
    badDate.items[locoAt].row.acquiredPrecision = 'day';
    expect(refusal(badDate).key).toBe('transfer.badItemInFile');
    const draft = structuredClone(pkg);
    draft.items[locoAt].row.status = 'draft';
    expect(Object.keys(refusal(draft).fields as object)).toEqual(['row.draftSource']);
    const details = structuredClone(pkg);
    details.items[locoAt].details.structure = { lighted: true };
    expect(Object.keys(refusal(details).fields as object)).toEqual(['details.structure']);
    const badDetail = structuredClone(pkg);
    badDetail.items[locoAt].details.locomotive.shortAddress = 500;
    expect(Object.keys(refusal(badDetail).fields as object)).toEqual(['details.locomotive.shortAddress']);
  });
});
