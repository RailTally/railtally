import { afterEach, describe, expect, it } from 'vitest';
import {
  addIdentifier,
  CoreError,
  createProduct,
  createReference,
  deleteProduct,
  findProductsByBarcode,
  getProduct,
  listProducts,
  removeIdentifier,
  restoreProduct,
  setProductContents,
  splitByWeights,
  updateProduct,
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

function world() {
  const s = setup();
  const atlas = createReference(s.db, s.ctx, 'manufacturer', { name: 'Atlas' });
  const kato = createReference(s.db, s.ctx, 'manufacturer', { name: 'Kato' });
  const master = createReference(s.db, s.ctx, 'product_line', { name: 'Master', manufacturerId: atlas.id });
  const n = createReference(s.db, s.ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
  const bnsf = createReference(s.db, s.ctx, 'road_name', {
    name: 'BNSF Railway',
    kind: 'class1',
    reportingMark: 'BNSF',
  });
  return { ...s, atlas, kato, master, n, bnsf };
}

describe('creating products', () => {
  it('stores raw and normalized catalog and road numbers, dates and MSRP', () => {
    const { db, ctx, atlas, master, n, bnsf } = world();
    const { product, warnings } = createProduct(db, ctx, {
      category: 'rolling_stock',
      name: "50' Rib-Side Boxcar",
      manufacturerId: atlas.id,
      productLineId: master.id,
      scaleId: n.id,
      catalogNumber: ' 50 006 188 ',
      factoryRoadNameId: bnsf.id,
      factoryRoadNumber: '06510',
      release: { on: '2026-03-01', precision: 'month' },
      msrp: { amountMinor: 3295, currency: 'USD' },
    });
    expect(warnings).toEqual([]);
    expect(product).toMatchObject({
      catalogNumberRaw: '50 006 188',
      catalogNumberNorm: '50006188',
      factoryRoadNumber: '06510',
      factoryRoadNumberNorm: '06510',
      releaseOn: '2026-03-01',
      releasePrecision: 'month',
      msrpMinor: 3295,
      msrpCurrency: 'USD',
      piecesPerPack: 1,
      identifiers: [],
      contents: [],
    });
  });

  it("checks each category's attributes", () => {
    const { db, ctx, kato } = world();
    expect(
      createProduct(db, ctx, {
        category: 'track',
        name: 'Unitrack 248mm straight',
        manufacturerId: kato.id,
        catalogNumber: '20-000',
        piecesPerPack: 4,
        attributes: { piece_type: 'straight', length_mm: 248 },
      }).product.attributes,
    ).toEqual({ piece_type: 'straight', length_mm: 248 });
    expect(
      errorCode(() => createProduct(db, ctx, { category: 'track', name: 'X', attributes: { radius_feet: 3 } })),
    ).toBe('validation_failed');
  });

  it('requires the product line to belong to the manufacturer, and links to exist', () => {
    const { db, ctx, kato, master } = world();
    expect(
      errorCode(() =>
        createProduct(db, ctx, {
          category: 'locomotive',
          name: 'X',
          manufacturerId: kato.id,
          productLineId: master.id,
        }),
      ),
    ).toBe('validation_failed');
    expect(errorCode(() => createProduct(db, ctx, { category: 'locomotive', name: 'X', scaleId: 'nope' }))).toBe(
      'validation_failed',
    );
    expect(errorCode(() => createProduct(db, ctx, { name: 'No category' }))).toBe('validation_failed');
  });

  it('links track to a track system from the same maker', () => {
    const { db, ctx, kato, atlas } = world();
    const unitrack = createReference(db, ctx, 'track_system', { name: 'Kato Unitrack', manufacturerId: kato.id });
    const straight = createProduct(db, ctx, {
      category: 'track',
      name: 'Unitrack 248mm straight',
      manufacturerId: kato.id,
      trackSystemId: unitrack.id,
    }).product;
    expect(straight.trackSystemId).toBe(unitrack.id);
    expect(
      errorCode(() =>
        createProduct(db, ctx, { category: 'track', name: 'X', manufacturerId: atlas.id, trackSystemId: unitrack.id }),
      ),
    ).toBe('validation_failed');
    // Changing the maker re-checks the system already on the product.
    expect(errorCode(() => updateProduct(db, ctx, straight.id, { version: 1, manufacturerId: atlas.id }))).toBe(
      'validation_failed',
    );
  });

  it('warns (but allows) a likely duplicate catalog number from the same maker', () => {
    const { db, ctx, atlas, kato } = world();
    const first = createProduct(db, ctx, {
      category: 'locomotive',
      name: 'GP38-2',
      manufacturerId: atlas.id,
      catalogNumber: '40004747',
    });
    const second = createProduct(db, ctx, {
      category: 'locomotive',
      name: 'GP38-2 again',
      manufacturerId: atlas.id,
      catalogNumber: '400-04747',
    });
    expect(second.warnings).toEqual([
      expect.objectContaining({ code: 'possible_duplicate', productIds: [first.product.id] }),
    ]);
    const otherMaker = createProduct(db, ctx, {
      category: 'locomotive',
      name: 'X',
      manufacturerId: kato.id,
      catalogNumber: '40004747',
    });
    expect(otherMaker.warnings).toEqual([]);
  });
});

describe('editing and finding products', () => {
  it('needs the current version and re-checks attributes when the category changes', () => {
    const { db, ctx } = world();
    const { product } = createProduct(db, ctx, { category: 'track', name: 'Piece', attributes: { length_mm: 248 } });
    expect(errorCode(() => updateProduct(db, ctx, product.id, { version: 1, category: 'locomotive' }))).toBe(
      'validation_failed',
    );
    const ok = updateProduct(db, ctx, product.id, { version: 1, name: 'Straight 248mm' });
    expect(ok.product).toMatchObject({ name: 'Straight 248mm', version: 2 });
    expect(errorCode(() => updateProduct(db, ctx, product.id, { version: 1, name: 'Stale' }))).toBe('version_conflict');
  });

  it('lists by category and catalog number in any spelling, and hides trashed products', () => {
    const { db, ctx, atlas } = world();
    const { product } = createProduct(db, ctx, {
      category: 'locomotive',
      name: 'GP38-2',
      manufacturerId: atlas.id,
      catalogNumber: '40004747',
    });
    createProduct(db, ctx, { category: 'structure', name: 'Station' });
    expect(listProducts(db, ctx.collectionId, { category: 'locomotive' })).toHaveLength(1);
    expect(listProducts(db, ctx.collectionId, { catalogNumber: '4000-4747' })).toHaveLength(1);
    deleteProduct(db, ctx, product.id);
    expect(listProducts(db, ctx.collectionId)).toHaveLength(1);
    expect(restoreProduct(db, ctx, product.id).deletedAt).toBeNull();
    expect(listProducts(db, ctx.collectionId)).toHaveLength(2);
  });
});

describe('identifiers', () => {
  it('normalizes barcodes, ignores re-adds, and finds products by any printed form', () => {
    const { db, ctx } = world();
    const { product } = createProduct(db, ctx, { category: 'locomotive', name: 'GP38-2' });
    const first = addIdentifier(db, ctx, product.id, { kind: 'upc', value: '0 12345 67890 5' });
    expect(first.identifier).toMatchObject({ value: '0 12345 67890 5', valueNorm: '00012345678905' });
    const again = addIdentifier(db, ctx, product.id, { kind: 'upc', value: '012345678905' });
    expect(again.identifier.id).toBe(first.identifier.id);
    expect(findProductsByBarcode(db, ctx.collectionId, '0012345678905').map((p) => p.id)).toEqual([product.id]);
    removeIdentifier(db, ctx, product.id, first.identifier.id);
    expect(getProduct(db, ctx.collectionId, product.id).identifiers).toEqual([]);
  });

  it('warns when another product already carries the same code', () => {
    const { db, ctx } = world();
    const a = createProduct(db, ctx, { category: 'rolling_stock', name: 'Car #1' }).product;
    const b = createProduct(db, ctx, { category: 'rolling_stock', name: 'Car #2' }).product;
    addIdentifier(db, ctx, a.id, { kind: 'upc', value: '012345678905' });
    const res = addIdentifier(db, ctx, b.id, { kind: 'upc', value: '012345678905' });
    expect(res.warnings).toEqual([expect.objectContaining({ code: 'shared_barcode', productIds: [a.id] })]);
    expect(findProductsByBarcode(db, ctx.collectionId, '012345678905')).toHaveLength(2);
  });
});

describe('pack contents', () => {
  it('records what a set contains and refuses loops', () => {
    const { db, ctx } = world();
    const set = createProduct(db, ctx, { category: 'rolling_stock', name: '3-pack' }).product;
    const car = createProduct(db, ctx, { category: 'rolling_stock', name: 'Hopper' }).product;
    const cab = createProduct(db, ctx, { category: 'rolling_stock', name: 'Caboose' }).product;
    const view = setProductContents(db, ctx, set.id, [
      { childProductId: car.id, quantity: 2 },
      { childProductId: cab.id },
    ]);
    expect(view.contents.map((c) => [c.childName, c.quantity])).toEqual([
      ['Hopper', 2],
      ['Caboose', 1],
    ]);
    expect(errorCode(() => setProductContents(db, ctx, set.id, [{ childProductId: set.id }]))).toBe(
      'validation_failed',
    );
    expect(errorCode(() => setProductContents(db, ctx, car.id, [{ childProductId: set.id }]))).toBe(
      'validation_failed',
    );
    expect(
      errorCode(() => setProductContents(db, ctx, set.id, [{ childProductId: car.id }, { childProductId: car.id }])),
    ).toBe('validation_failed');
  });
});

describe('splitByWeights', () => {
  it('splits exactly, giving remainders to the largest fractions', () => {
    expect(splitByWeights(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitByWeights(947, [1, 1, 1, 1, 1])).toEqual([190, 190, 189, 189, 189]);
    expect(splitByWeights(1000, [3, 1])).toEqual([750, 250]);
    expect(splitByWeights(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
    expect(splitByWeights(10, [0, 0])).toEqual([5, 5]);
    expect(splitByWeights(10, [])).toEqual([]);
    for (const [t, w] of [
      [12345, [2, 3, 5, 7]],
      [1, [1, 1, 1]],
    ] as const) {
      expect(splitByWeights(t, [...w]).reduce((a, b) => a + b, 0)).toBe(t);
    }
  });
});
