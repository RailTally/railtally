import { externalRefs } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createItem,
  createProduct,
  createReference,
  deleteItem,
  matchJmriRoster,
  resolveJmriDecoder,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function world() {
  const t = setup();
  const ns = createReference(t.db, t.ctx, 'road_name', {
    name: 'Norfolk Southern',
    reportingMark: 'NS',
    kind: 'class1',
  });
  const csx = createReference(t.db, t.ctx, 'road_name', {
    name: 'CSX Transportation',
    reportingMark: 'CSXT',
    kind: 'class1',
  });
  const { product } = createProduct(t.db, t.ctx, { category: 'locomotive', name: 'EMD SD40-2' });
  const loco = (roadNameId: string | null, number: string, extra: Record<string, unknown> = {}) =>
    createItem(t.db, t.ctx, {
      productId: product.id,
      status: 'owned',
      currentRoadNameId: roadNameId,
      currentRoadNumber: number,
      ...extra,
    });
  const link = (rosterId: string, itemId: string, profile = '') =>
    t.db
      .insert(externalRefs)
      .values({
        collectionId: t.collectionId,
        system: 'jmri_roster',
        profile,
        targetType: 'item',
        targetId: itemId,
        externalId: rosterId,
      })
      .run();
  const match = (
    entries: { id: string; roadName: string | null; roadNumber: string | null; dccAddress?: number | null }[],
    profile = '',
  ) =>
    matchJmriRoster(
      t.db,
      t.collectionId,
      profile,
      entries.map((e) => ({ dccAddress: null, ...e })),
    );
  return { ...t, ns, csx, product, loco, link, match };
}

describe('matching JMRI roster entries to items', () => {
  it('matches by road + number, whether JMRI names the road or its reporting mark', () => {
    const { ns, loco, match } = world();
    const a = loco(ns.id, '3052');
    const b = loco(ns.id, '0911');
    const r = match([
      { id: 'NS-3052', roadName: 'Norfolk Southern', roadNumber: '3052' },
      { id: 'NS-911', roadName: 'NS', roadNumber: '0911' },
      { id: 'NS-911b', roadName: 'NS', roadNumber: '911' }, // leading zeros count: not the same number
    ]);
    expect(r[0]).toEqual({
      entryId: 'NS-3052',
      roadNameId: ns.id,
      match: { kind: 'matched', itemId: a.id, by: 'road_number' },
    });
    expect(r[1]?.match).toEqual({ kind: 'matched', itemId: b.id, by: 'road_number' });
    expect(r[2]?.match).toEqual({ kind: 'new' });
  });

  it('prefers a stored link, per profile, and ignores links to deleted items', () => {
    const { db, ctx, ns, loco, link, match } = world();
    const a = loco(ns.id, '3052');
    const renumbered = loco(ns.id, '9999');
    link('NS-3052', renumbered.id);
    expect(match([{ id: 'NS-3052', roadName: 'NS', roadNumber: '3052' }])[0]?.match).toEqual({
      kind: 'linked',
      itemId: renumbered.id,
    });
    // Another layout's roster isn't linked yet: road + number decides there.
    expect(match([{ id: 'NS-3052', roadName: 'NS', roadNumber: '3052' }], 'Club')[0]?.match).toMatchObject({
      kind: 'matched',
      itemId: a.id,
    });
    deleteItem(db, ctx, renumbered.id);
    expect(match([{ id: 'NS-3052', roadName: 'NS', roadNumber: '3052' }])[0]?.match).toMatchObject({
      kind: 'matched',
      itemId: a.id,
    });
  });

  it('asks when the item is linked to a roster ID missing from the file, skips it when that ID is there', () => {
    const { ns, loco, link, match } = world();
    const a = loco(ns.id, '3052');
    link('NS-3052-old', a.id);
    expect(match([{ id: 'NS-3052', roadName: 'NS', roadNumber: '3052' }])[0]?.match).toEqual({
      kind: 'ambiguous',
      candidates: [a.id],
      reason: 'linked_elsewhere',
    });
    const both = match([
      { id: 'NS-3052-old', roadName: 'NS', roadNumber: '3052' },
      { id: 'NS-3052', roadName: 'NS', roadNumber: '3052' },
    ]);
    expect(both.map((r) => r.match.kind)).toEqual(['linked', 'new']);
  });

  it('follows the RailTally ID tag the export writes, even after a rename in JMRI', () => {
    const { ns, loco, link, match } = world();
    const a = loco(ns.id, '3052');
    link('NS-3052', a.id);
    expect(
      match([{ id: 'GP40-3052', roadName: 'NS', roadNumber: '3052', attributes: { RailTally: a.id } } as never])[0]
        ?.match,
    ).toEqual({ kind: 'linked', itemId: a.id });
  });

  it('lets the DCC address pick between identical road numbers, else asks', () => {
    const { ns, loco, match } = world();
    const a = loco(ns.id, '8705', { locomotive: { longAddress: 8705 } });
    const b = loco(ns.id, '8705', { locomotive: { longAddress: 1705 } });
    expect(match([{ id: 'x', roadName: 'NS', roadNumber: '8705', dccAddress: 1705 }])[0]?.match).toEqual({
      kind: 'matched',
      itemId: b.id,
      by: 'road_number_address',
    });
    expect(match([{ id: 'x', roadName: 'NS', roadNumber: '8705', dccAddress: 3 }])[0]?.match).toEqual({
      kind: 'ambiguous',
      candidates: [a.id, b.id],
      reason: 'several_items',
    });
  });

  it("asks instead of guessing when the road doesn't agree or can't be read", () => {
    const { ns, csx, loco, match } = world();
    const a = loco(csx.id, '701');
    const b = loco(null, '100');
    const r = match([
      { id: 'NS-701', roadName: 'NS', roadNumber: '701' },
      { id: 'USN-100', roadName: 'United States Navy', roadNumber: '100' },
      { id: 'Q-100', roadName: null, roadNumber: '100' },
    ]);
    expect(r[0]).toMatchObject({
      roadNameId: ns.id,
      match: { kind: 'ambiguous', candidates: [a.id], reason: 'road_differs' },
    });
    expect(r[1]).toMatchObject({
      roadNameId: null,
      match: { kind: 'ambiguous', candidates: [b.id], reason: 'road_differs' },
    });
    expect(r[2]?.match).toEqual({ kind: 'ambiguous', candidates: [b.id], reason: 'road_unknown' });
  });

  it('only considers locomotives that are owned or preordered', () => {
    const { db, ctx, ns, loco, match } = world();
    loco(ns.id, '1', { status: 'sold' });
    const { product: car } = createProduct(db, ctx, { category: 'rolling_stock', name: 'Box car' });
    createItem(db, ctx, { productId: car.id, status: 'owned', currentRoadNameId: ns.id, currentRoadNumber: '2' });
    const p = loco(ns.id, '3', { status: 'preordered' });
    const r = match([
      { id: 'a', roadName: 'NS', roadNumber: '1' },
      { id: 'b', roadName: 'NS', roadNumber: '2' },
      { id: 'c', roadName: 'NS', roadNumber: '3' },
    ]);
    expect(r.map((x) => x.match.kind)).toEqual(['new', 'new', 'matched']);
    expect(r[2]?.match).toMatchObject({ itemId: p.id });
  });

  it('two entries wanting the same item both wait for the person to choose', () => {
    const { ns, loco, match } = world();
    const a = loco(ns.id, '6920');
    const r = match([
      { id: 'NS-6920', roadName: 'NS', roadNumber: '6920' },
      { id: 'NS-6920-copy', roadName: 'Norfolk Southern', roadNumber: '6920' },
    ]);
    for (const x of r) expect(x.match).toEqual({ kind: 'ambiguous', candidates: [a.id], reason: 'claimed_twice' });
  });

  it('two entries carrying the same RailTally ID ask too, instead of failing (L2 review D2)', () => {
    const { ns, loco, match } = world();
    const a = loco(ns.id, '6920');
    const r = match([
      { id: 'NS-6920', roadName: 'NS', roadNumber: '6920', attributes: { RailTally: a.id } } as never,
      { id: 'NS-6920-copy', roadName: 'NS', roadNumber: '6920', attributes: { RailTally: a.id } } as never,
    ]);
    for (const x of r) expect(x.match).toEqual({ kind: 'ambiguous', candidates: [a.id], reason: 'claimed_twice' });
  });
});

describe('decoders from a JMRI roster', () => {
  it('finds the decoder by family or alias, and the maker by NMRA ID', () => {
    const { db, collectionId, ctx } = world();
    const ls5 = createReference(db, ctx, 'decoder_model', { name: 'ESU LokSound 5', aliases: ['LokSound 5'] });
    const p4 = createReference(db, ctx, 'decoder_model', { name: 'BLI Paragon 4', aliases: ['Paragon 4'] });
    expect(
      resolveJmriDecoder(db, collectionId, {
        decoderFamily: 'ESU LokSound 5',
        decoderModel: 'LokSound 5 nano DCC',
        decoderManufacturerId: 151,
      }),
    ).toEqual({ decoderModelId: ls5.id, makerName: 'Electronic Solutions Ulm GmbH' });
    expect(
      resolveJmriDecoder(db, collectionId, {
        decoderFamily: 'Paragon 4',
        decoderModel: 'Diesel',
        decoderManufacturerId: 38,
      }),
    ).toEqual({ decoderModelId: p4.id, makerName: 'Broadway Limited Imports, LLC' });
    expect(
      resolveJmriDecoder(db, collectionId, {
        decoderFamily: 'Mystery',
        decoderModel: null,
        decoderManufacturerId: 238,
      }),
    ).toEqual({ decoderModelId: null, makerName: null });
  });
});
