import { afterEach, describe, expect, it } from 'vitest';
import { createItem, createProduct, createReference, listItemSummaries } from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('item list rows', () => {
  it('label rolling stock by car type, with the main type in front of a sub-type', () => {
    const { db, ctx, collectionId } = setup();
    const boxcar = createReference(db, ctx, 'car_type', { name: 'Boxcar' });
    const fifty = createReference(db, ctx, 'car_type', { name: "50' boxcar", parentId: boxcar.id });
    const gondola = createReference(db, ctx, 'car_type', { name: 'Gondola' });
    const a = createItem(db, ctx, {
      category: 'rolling_stock',
      name: "50' Box Car",
      equipment: { carTypeId: fifty.id },
    });
    const b = createItem(db, ctx, { category: 'rolling_stock', equipment: { carTypeId: gondola.id } });
    const c = createItem(db, ctx, { category: 'locomotive', name: 'SD40-2' });

    const rows = new Map(listItemSummaries(db, collectionId).map((r) => [r.id, r]));
    expect(rows.get(a.id)?.carType).toBe("Boxcar · 50' boxcar");
    expect(rows.get(b.id)?.carType).toBe('Gondola');
    expect(rows.get(c.id)).toMatchObject({ carType: null, displayName: 'SD40-2' });
  });

  it('carry a locomotive prototype model: the item own, else its product, else none', () => {
    const { db, ctx, collectionId } = setup();
    const gp = createReference(db, ctx, 'prototype_model', { name: 'EMD GP38-2' });
    const sd = createReference(db, ctx, 'prototype_model', { name: 'EMD SD40-2' });
    const own = createItem(db, ctx, {
      category: 'locomotive',
      name: 'Union Pacific 2001',
      equipment: { prototypeModelId: gp.id },
    });
    const product = createProduct(db, ctx, {
      category: 'locomotive',
      name: 'UP 2002',
      prototypeModelId: sd.id,
    }).product;
    const viaProduct = createItem(db, ctx, { productId: product.id });
    const none = createItem(db, ctx, { category: 'locomotive', name: 'Mystery' });
    const rows = new Map(listItemSummaries(db, collectionId).map((r) => [r.id, r]));
    expect(rows.get(own.id)?.prototypeModel).toBe('EMD GP38-2');
    expect(rows.get(viaProduct.id)?.prototypeModel).toBe('EMD SD40-2');
    expect(rows.get(none.id)?.prototypeModel).toBeNull();
  });
});
