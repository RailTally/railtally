import { afterEach, describe, expect, it } from 'vitest';
import {
  CoreError,
  createItem,
  createOrder,
  createProduct,
  createReference,
  deleteOrder,
  getInstallSetting,
  getSettings,
  listItemSummaries,
  listReference,
  setInstallSetting,
  updateCollection,
  updateSettings,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function errorCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? e.code : `not a CoreError: ${String(e)}`;
  }
}

describe('settings', () => {
  it('returns defaults, stores changes, and checks scale ids', () => {
    const { db, ctx } = setup();
    expect(getSettings(db, ctx.collectionId)).toMatchObject({
      'display.condition_scale': 'plain',
      'items.default_scale_id': null,
      'scales.mine': [],
    });
    const n = createReference(db, ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
    const s = updateSettings(db, ctx, { 'items.default_scale_id': n.id, 'scales.mine': [n.id, n.id] });
    expect(s['items.default_scale_id']).toBe(n.id);
    expect(s['scales.mine']).toEqual([n.id]);
    expect(errorCode(() => updateSettings(db, ctx, { 'scales.mine': ['nope'] }))).toBe('validation_failed');
    expect(errorCode(() => updateSettings(db, ctx, { 'unknown.key': 1 }))).toBe('validation_failed');
    expect(errorCode(() => updateSettings(db, ctx, { 'display.condition_scale': 'fancy' }))).toBe('validation_failed');
    expect(
      updateSettings(db, ctx, { 'display.hidden_categories': ['electronics', 'electronics'] })[
        'display.hidden_categories'
      ],
    ).toEqual(['electronics']);
    expect(errorCode(() => updateSettings(db, ctx, { 'display.hidden_categories': ['boats'] }))).toBe(
      'validation_failed',
    );
  });

  it('"My scales" hides makers that only make other scales, but keeps untagged ones', () => {
    const { db, ctx } = setup();
    const n = createReference(db, ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
    const ho = createReference(db, ctx, 'scale', { name: 'HO', ratio: 87, gaugeMm: 16.5 });
    createReference(db, ctx, 'manufacturer', { name: 'Kato', scaleIds: [n.id, ho.id] });
    createReference(db, ctx, 'manufacturer', { name: 'Rapido', scaleIds: [ho.id] });
    createReference(db, ctx, 'manufacturer', { name: 'Small Shop' });
    const names = listReference(db, ctx.collectionId, 'manufacturer', { scales: [n.id] }).map((r) => r.name);
    expect(names.sort()).toEqual(['Kato', 'Small Shop']);
    expect(listReference(db, ctx.collectionId, 'manufacturer', { scales: [] })).toHaveLength(3);
  });

  it('filters makers by the categories they make, keeping untagged ones', () => {
    const { db, ctx } = setup();
    createReference(db, ctx, 'manufacturer', { name: 'Kato', categories: ['locomotive', 'track'] });
    createReference(db, ctx, 'manufacturer', { name: 'Digitrax', categories: ['electronics'] });
    createReference(db, ctx, 'manufacturer', { name: 'Small Shop' });
    const track = listReference(db, ctx.collectionId, 'manufacturer', { category: 'track' }).map((r) => r.name);
    expect(track.sort()).toEqual(['Kato', 'Small Shop']);
    expect(
      listReference(db, ctx.collectionId, 'manufacturer', { category: 'electronics' })
        .map((r) => r.name)
        .sort(),
    ).toEqual(['Digitrax', 'Small Shop']);
    expect(errorCode(() => createReference(db, ctx, 'manufacturer', { name: 'X', categories: ['boats'] }))).toBe(
      'validation_failed',
    );
  });

  it('filters road names and prototype models by "My regions", keeping ones with no country', () => {
    const { db, ctx } = setup();
    createReference(db, ctx, 'road_name', { name: 'Union Pacific', kind: 'class1', country: 'US' });
    createReference(db, ctx, 'road_name', { name: 'Deutsche Bundesbahn', kind: 'regional', country: 'DE' });
    createReference(db, ctx, 'road_name', { name: 'Copper Valley Lines', kind: 'fictional' });
    createReference(db, ctx, 'prototype_model', { name: 'EMD SD40-2', attributes: { country: 'US' } });
    createReference(db, ctx, 'prototype_model', { name: 'DB Class 218', attributes: { country: 'DE' } });
    createReference(db, ctx, 'manufacturer', { name: 'Roco', country: 'AT' });

    const names = (kind: 'road_name' | 'prototype_model' | 'manufacturer', regions: string[]) =>
      listReference(db, ctx.collectionId, kind, { regions })
        .map((r) => r.name)
        .sort();
    expect(names('road_name', ['north_america'])).toEqual(['Copper Valley Lines', 'Union Pacific']);
    expect(names('road_name', ['central_europe'])).toEqual(['Copper Valley Lines', 'Deutsche Bundesbahn']);
    expect(names('road_name', [])).toHaveLength(3); // empty = all
    expect(names('prototype_model', ['north_america'])).toEqual(['EMD SD40-2']);
    expect(names('manufacturer', ['north_america'])).toEqual(['Roco']); // makers sell everywhere

    expect(updateSettings(db, ctx, { 'regions.mine': ['north_america', 'uk_ireland'] })['regions.mine']).toEqual([
      'north_america',
      'uk_ireland',
    ]);
    expect(errorCode(() => updateSettings(db, ctx, { 'regions.mine': ['atlantis'] }))).toBe('validation_failed');
    expect(
      errorCode(() => createReference(db, ctx, 'prototype_model', { name: 'X', attributes: { country: 'usa' } })),
    ).toBe('validation_failed');
  });

  it('updates the collection, but not its base currency once there are orders', () => {
    const { db, ctx } = setup();
    const renamed = updateCollection(db, ctx, { version: 1, name: 'My trains', units: 'metric', baseCurrency: 'CAD' });
    expect(renamed).toMatchObject({ name: 'My trains', units: 'metric', baseCurrency: 'CAD', version: 2 });
    expect(errorCode(() => updateCollection(db, ctx, { version: 2, timezone: 'Mars/Olympus' }))).toBe(
      'validation_failed',
    );
    const order = createOrder(db, ctx, { orderedOn: '2026-11-01', currency: 'CAD' });
    expect(errorCode(() => updateCollection(db, ctx, { version: 2, baseCurrency: 'USD' }))).toBe('validation_failed');
    // An order in the trash still counts: restoring it would bring back a rate for the old base (L2 review B8).
    deleteOrder(db, ctx, order.id);
    expect(errorCode(() => updateCollection(db, ctx, { version: 2, baseCurrency: 'USD' }))).toBe('validation_failed');
    expect(updateCollection(db, ctx, { version: 2, timezone: 'America/Chicago' }).timezone).toBe('America/Chicago');
  });
});

describe('install settings', () => {
  it('a setting whose default is null can be set and cleared again', () => {
    const { db } = setup();
    expect(getInstallSetting(db, 'signin.open_as')).toBeNull();
    setInstallSetting(db, 'signin.open_as', { userId: 'some-user', scope: 'app' });
    expect(getInstallSetting(db, 'signin.open_as')).toEqual({ userId: 'some-user', scope: 'app' });
    expect(setInstallSetting(db, 'signin.open_as', null)).toBeNull();
    expect(getInstallSetting(db, 'signin.open_as')).toBeNull();
    setInstallSetting(db, 'signin.open_as', null);
    expect(getInstallSetting(db, 'signin.open_as')).toBeNull();
  });
});

describe('default scale and My scales', () => {
  it('fills in the only scale, keeps the default inside My scales, and clears it when dropped', () => {
    const { db, ctx } = setup();
    const n = createReference(db, ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
    const ho = createReference(db, ctx, 'scale', { name: 'HO', ratio: 87, gaugeMm: 16.5 });
    const z = createReference(db, ctx, 'scale', { name: 'Z', ratio: 220, gaugeMm: 6.5 });
    expect(updateSettings(db, ctx, { 'scales.mine': [n.id] })['items.default_scale_id']).toBe(n.id);
    const two = updateSettings(db, ctx, { 'scales.mine': [n.id, ho.id] });
    expect(two['items.default_scale_id']).toBe(n.id);
    expect(updateSettings(db, ctx, { 'items.default_scale_id': ho.id })['items.default_scale_id']).toBe(ho.id);
    expect(errorCode(() => updateSettings(db, ctx, { 'items.default_scale_id': z.id }))).toBe('validation_failed');
    expect(updateSettings(db, ctx, { 'scales.mine': [n.id, z.id] })['items.default_scale_id']).toBeNull();
    // With no scales picked, any scale can be the default.
    expect(
      updateSettings(db, ctx, { 'scales.mine': [], 'items.default_scale_id': z.id })['items.default_scale_id'],
    ).toBe(z.id);
  });
});

describe('item summaries', () => {
  it('resolve product, maker, catalog number, scale, road and location names', () => {
    const { db, ctx } = setup();
    const kato = createReference(db, ctx, 'manufacturer', { name: 'Kato' });
    const n = createReference(db, ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
    const bnsf = createReference(db, ctx, 'road_name', { name: 'BNSF Railway', kind: 'class1', reportingMark: 'BNSF' });
    const shelf = createReference(db, ctx, 'location', { name: 'Shelf A', kind: 'storage' });
    const p = createProduct(db, ctx, {
      category: 'locomotive',
      name: 'SD40-2',
      manufacturerId: kato.id,
      scaleId: n.id,
      catalogNumber: '176-8521',
      factoryRoadNameId: bnsf.id,
      factoryRoadNumber: '6510',
    }).product;
    createItem(db, ctx, { productId: p.id, locationId: shelf.id });
    createItem(db, ctx, { category: 'structure', name: 'Station' });
    const rows = listItemSummaries(db, ctx.collectionId);
    expect(rows.find((r) => r.productId === p.id)).toMatchObject({
      displayName: 'SD40-2',
      manufacturerName: 'Kato',
      catalogNumber: '176-8521',
      scaleName: 'N',
      roadName: 'BNSF Railway',
      reportingMark: 'BNSF',
      roadNumber: '6510',
      locationName: 'Shelf A',
    });
    expect(rows.find((r) => r.displayName === 'Station')).toMatchObject({ productName: null, roadName: null });
  });
});
