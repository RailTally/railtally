import { afterEach, describe, expect, it } from 'vitest';
import {
  addModification,
  applyImport,
  CoreError,
  createItem,
  createProduct,
  createReference,
  getItem,
  listItemSummaries,
  searchItems,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function world() {
  const t = setup();
  const dow = createReference(t.db, t.ctx, 'road_name', {
    name: 'Dow Chemical',
    reportingMark: 'DOWX',
    kind: 'private_owner',
  });
  const gatx = createReference(t.db, t.ctx, 'road_name', { name: 'GATX', reportingMark: 'GATX', kind: 'leasing' });
  return { ...t, dow, gatx };
}

describe('reporting mark as lettered', () => {
  it('comes from the product, is kept in capitals, and wins in lists and search', () => {
    const { db, ctx, collectionId, dow } = world();
    const { product } = createProduct(db, ctx, {
      category: 'rolling_stock',
      name: '17,600 gal tank car',
      factoryRoadNameId: dow.id,
      factoryRoadNumber: '12345',
      factoryReportingMark: 'gatx',
    });
    expect(product.factoryReportingMark).toBe('GATX');
    const item = createItem(db, ctx, { productId: product.id, status: 'owned' });
    expect(getItem(db, collectionId, item.id)).toMatchObject({
      deliveredReportingMark: 'GATX',
      currentReportingMark: 'GATX',
      currentRoadNameId: dow.id,
    });
    const [summary] = listItemSummaries(db, collectionId);
    expect(summary).toMatchObject({ roadName: 'Dow Chemical', reportingMark: 'GATX', letteredMark: 'GATX' });
    expect(searchItems(db, collectionId, 'GATX 12345').map((h) => h.itemId)).toContain(item.id);
  });

  it("uses the road name's own mark when none is lettered", () => {
    const { db, ctx, collectionId, dow } = world();
    createItem(db, ctx, { category: 'rolling_stock', name: 'Tank car', status: 'owned', deliveredRoadNameId: dow.id });
    expect(listItemSummaries(db, collectionId)[0]).toMatchObject({ reportingMark: 'DOWX', letteredMark: null });
  });

  it('changes only through a modification once owned, and rejects nonsense', () => {
    const { db, ctx, collectionId, dow } = world();
    const item = createItem(db, ctx, {
      category: 'rolling_stock',
      name: 'Tank car',
      status: 'owned',
      deliveredRoadNameId: dow.id,
    });
    addModification(db, ctx, [item.id], {
      kind: 'renumber',
      performed: { on: '2026-11-01', precision: 'day' },
      changes: { currentReportingMark: 'GATX', currentRoadNumber: '9' },
    });
    expect(getItem(db, collectionId, item.id)).toMatchObject({ currentReportingMark: 'GATX', currentRoadNumber: '9' });
    expect(() =>
      createItem(db, ctx, { category: 'rolling_stock', status: 'owned', name: 'x', deliveredReportingMark: 'G4TX' }),
    ).toThrow(CoreError);
  });

  it('import: "Dow Chemical (GATX)" is the Dow road lettered with the GATX mark', () => {
    const { db, ctx, collectionId, dow } = world();
    const rows = [
      ['Manufacture', 'Car Type', 'Road Name', 'Road Number'],
      ['Atlas', 'Tank car', 'Dow Chemical (GATX)', '12345'],
      ['Atlas', 'Tank car', 'Dow Chemical (DOWX)', '777'],
    ];
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'D',
      defaults: { category: 'rolling_stock', status: 'owned' },
      columns: {
        A: { field: 'manufacturer' },
        B: { field: 'productName' },
        C: { field: 'roadName' },
        D: { field: 'roadNumber' },
      },
    };
    const { plan } = applyImport(db, ctx, { sheet: { name: 'S', rows }, mapping, sourceKind: 'csv' });
    expect(plan.rows.map((r) => r.reportingMark)).toEqual(['GATX', null]);
    const byNumber = Object.fromEntries(listItemSummaries(db, collectionId).map((s) => [s.roadNumber, s]));
    expect(byNumber['12345']).toMatchObject({ roadName: 'Dow Chemical', reportingMark: 'GATX', letteredMark: 'GATX' });
    expect(byNumber['777']).toMatchObject({ reportingMark: 'DOWX', letteredMark: null });
    expect(plan.rows.every((r) => r.roadName && 'id' in r.roadName && r.roadName.id === dow.id)).toBe(true);
  });
});
