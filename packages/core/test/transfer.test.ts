import { attachmentLinks, collections, memberships } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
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
