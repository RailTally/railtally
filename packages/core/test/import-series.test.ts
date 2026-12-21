// Series and Series # import columns (roadmap 6.3 SR2; data-model §4 `series`).

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyImport,
  createItem,
  createProduct,
  createReference,
  createSeriesEntry,
  deleteReference,
  deleteSeriesEntry,
  getProduct,
  linkSeriesProduct,
  listReference,
  listSeriesEntries,
  planImport,
  previewUndoImport,
  seriesProgress,
  suggestField,
  undoImport,
  unlinkSeriesProduct,
  updateSeriesEntry,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(() => {
  vi.useRealTimers();
  closeAll();
});

const HEAD = ['Manufacturer', 'Product #', 'Name', 'Series', 'Series #'];
const mapping = {
  headerRow: 1,
  firstColumn: 'A',
  lastColumn: 'E',
  defaults: { category: 'rolling_stock', status: 'owned' },
  columns: {
    A: { field: 'manufacturer' },
    B: { field: 'catalogNumber' },
    C: { field: 'productName' },
    D: { field: 'series' },
    E: { field: 'seriesNumber' },
  },
};
const sheet = (...rows: (string | null)[][]) => ({ name: 'States', rows: [HEAD, ...rows] });
const states = (rows: (string | null)[][]) => sheet(...rows);

describe('Series and Series # columns', () => {
  it('are guessed from their headers', () => {
    expect(suggestField('Series')).toBe('series');
    expect(suggestField('Series #')).toBe('seriesNumber');
    expect(suggestField('Series No')).toBe('seriesNumber');
  });

  it('import a series in one go: places named after the cars, reruns on one place', () => {
    const { db, ctx, collectionId } = setup();
    const s = states([
      ['Micro-Trains', '101', 'Ohio', 'State Cars', '14'],
      ['Micro-Trains', '102', 'Utah', 'State Cars', '#45'],
      ['Micro-Trains', '103', 'Ohio rerun', 'State Cars', '14'],
      ['Micro-Trains', '101', 'Ohio', 'State Cars', '14'],
    ]);
    const plan = planImport(db, collectionId, s, mapping);
    expect(plan.series).toEqual({ newEntries: 2, links: 3, linksToExisting: 0, ownedJoining: 0 });
    expect(plan.newReferences.filter((r) => r.kind === 'series').map((r) => r.name)).toEqual(['State Cars']);
    applyImport(db, ctx, { sheet: s, mapping, sourceKind: 'csv' });
    const [series] = listReference(db, collectionId, 'series');
    const entries = listSeriesEntries(db, collectionId, series?.id as string);
    expect(entries.map((e) => [e.number, e.label, e.productIds.length])).toEqual([
      ['14', 'Ohio', 2],
      ['45', 'Utah', 1],
    ]);
    const progress = seriesProgress(db, collectionId, series?.id as string);
    expect(progress.regular).toMatchObject({ total: 2, have: 2, extras: 2 });
  });

  it('puts a catalog entry you already had in the series, and says how many owned cars join', () => {
    const { db, ctx, collectionId } = setup();
    const mtl = createReference(db, ctx, 'manufacturer', { name: 'Micro-Trains' });
    const series = createReference(db, ctx, 'series', { name: 'State Cars' });
    const ohio = createSeriesEntry(db, ctx, series.id, { number: '14', label: 'Ohio (first run)' });
    const p = createProduct(db, ctx, {
      category: 'rolling_stock',
      name: 'Ohio',
      manufacturerId: mtl.id,
      catalogNumber: '101',
    });
    createItem(db, ctx, { productId: p.product.id, status: 'owned' });
    createItem(db, ctx, { productId: p.product.id, status: 'owned' });
    const s = states([['Micro-Trains', '101', 'Ohio', 'State Cars', '14']]);
    const plan = planImport(db, collectionId, s, mapping);
    expect(plan.series).toEqual({ newEntries: 0, links: 1, linksToExisting: 1, ownedJoining: 2 });
    applyImport(db, ctx, { sheet: s, mapping, sourceKind: 'csv' });
    expect(listSeriesEntries(db, collectionId, series.id)).toMatchObject([
      { id: ohio.id, label: 'Ohio (first run)', productIds: [p.product.id] },
    ]);
  });

  it('leaves a car already elsewhere in the series where it is, and warns about odd rows', () => {
    const { db, ctx, collectionId } = setup();
    const mtl = createReference(db, ctx, 'manufacturer', { name: 'Micro-Trains' });
    const series = createReference(db, ctx, 'series', { name: 'State Cars' });
    const utah = createSeriesEntry(db, ctx, series.id, { number: '45', label: 'Utah' });
    const p = createProduct(db, ctx, {
      category: 'rolling_stock',
      name: 'Ohio',
      manufacturerId: mtl.id,
      catalogNumber: '101',
    });
    linkSeriesProduct(db, ctx, utah.id, p.product.id);
    const s = states([
      ['Micro-Trains', '101', 'Ohio', 'State Cars', '14'],
      ['Micro-Trains', '200', 'Iowa', 'State Cars', '29'],
      ['Micro-Trains', '200', 'Iowa', 'State Cars', '30'],
      ['Micro-Trains', '300', 'Lonely', null, '7'],
      ['Micro-Trains', '400', 'Long', 'State Cars', 'x'.repeat(21)],
    ]);
    const plan = planImport(db, collectionId, s, mapping);
    expect(plan.rows[0]?.warnings.join(' ')).toContain('#45 Utah');
    expect(plan.rows[2]?.warnings.join(' ')).toContain('row 3');
    expect(plan.rows[3]?.warnings.join(' ')).toContain('"7"');
    expect(plan.rows[4]?.warnings.join(' ')).toContain('20');
    expect(plan.series).toMatchObject({ newEntries: 1, links: 1 });
    applyImport(db, ctx, { sheet: s, mapping, sourceKind: 'csv' });
    expect(listSeriesEntries(db, collectionId, series.id).map((e) => [e.number, e.productIds.length])).toEqual([
      ['29', 1],
      ['45', 1],
    ]);
  });
});

describe('undoing a series import', () => {
  it('removes the places and links it made, and the new series, but nothing that was there', () => {
    const { db, ctx, collectionId } = setup();
    const mtl = createReference(db, ctx, 'manufacturer', { name: 'Micro-Trains' });
    const old = createReference(db, ctx, 'series', { name: 'Presidents' });
    const lincoln = createSeriesEntry(db, ctx, old.id, { number: '16', label: 'Lincoln' });
    const p = createProduct(db, ctx, {
      category: 'rolling_stock',
      name: 'Lincoln',
      manufacturerId: mtl.id,
      catalogNumber: '16',
    });
    createItem(db, ctx, { productId: p.product.id, status: 'owned' });
    const s = states([
      ['Micro-Trains', '101', 'Ohio', 'State Cars', '14'],
      ['Micro-Trains', '16', 'Lincoln', 'Presidents', '16'],
    ]);
    const { batch } = applyImport(db, ctx, { sheet: s, mapping, sourceKind: 'csv' });
    expect(listSeriesEntries(db, collectionId, old.id)[0]?.productIds).toEqual([p.product.id]);
    expect(previewUndoImport(db, collectionId, batch.id).kept).toEqual([]);
    undoImport(db, ctx, batch.id);
    expect(listReference(db, collectionId, 'series').map((r) => r.name)).toEqual(['Presidents']);
    expect(listSeriesEntries(db, collectionId, old.id)).toMatchObject([{ id: lincoln.id, productIds: [] }]);
  });

  it('keeps a place edited or given another car since, and never removes a link put back by hand', () => {
    const { db, ctx, collectionId } = setup();
    const s = states([
      ['Micro-Trains', '101', 'Ohio', 'State Cars', '14'],
      ['Micro-Trains', '102', 'Utah', 'State Cars', '45'],
      ['Micro-Trains', '103', 'Iowa', 'State Cars', '29'],
    ]);
    const { batch } = applyImport(db, ctx, { sheet: s, mapping, sourceKind: 'csv' });
    const [series] = listReference(db, collectionId, 'series');
    const seriesId = series?.id as string;
    const byLabel = (label: string) => listSeriesEntries(db, collectionId, seriesId).find((e) => e.label === label);
    const [ohio, iowa, utah] = [byLabel('Ohio'), byLabel('Iowa'), byLabel('Utah')];
    // Ohio renamed; Utah gets another car by hand; Iowa's car taken off and put back by hand.
    updateSeriesEntry(db, ctx, ohio?.id as string, { label: 'Ohio!', version: ohio?.version as number });
    const mtl = listReference(db, collectionId, 'manufacturer')[0];
    const other = createProduct(db, ctx, { category: 'rolling_stock', name: 'Utah rerun', manufacturerId: mtl?.id });
    linkSeriesProduct(db, ctx, utah?.id as string, other.product.id);
    const iowaCar = iowa?.productIds[0] as string;
    unlinkSeriesProduct(db, ctx, iowa?.id as string, iowaCar);
    linkSeriesProduct(db, ctx, iowa?.id as string, iowaCar);

    const kept = previewUndoImport(db, collectionId, batch.id).kept.filter((k) => k.type === 'series_entry');
    expect(kept.map((k) => k.name).sort()).toEqual(['#14 Ohio!', '#29 Iowa', '#45 Utah']);
    undoImport(db, ctx, batch.id);
    // The series stays, since places in it stay.
    const after = listSeriesEntries(db, collectionId, seriesId);
    expect(after.map((e) => e.label).sort()).toEqual(['Iowa', 'Ohio!', 'Utah']);
    expect(after.find((e) => e.label === 'Iowa')?.productIds).toEqual([iowaCar]);
  });

  it('keeps a catalog entry it made once you put it in another series by hand', () => {
    const { db, ctx, collectionId } = setup();
    const { batch } = applyImport(db, ctx, {
      sheet: states([['Micro-Trains', '101', 'Ohio', 'State Cars', '14']]),
      mapping,
      sourceKind: 'csv',
    });
    const [states1] = listReference(db, collectionId, 'series');
    const productId = listSeriesEntries(db, collectionId, states1?.id as string)[0]?.productIds[0] as string;
    const favourites = createReference(db, ctx, 'series', { name: 'Favourites' });
    const fav = createSeriesEntry(db, ctx, favourites.id, { number: '1', label: 'Ohio' });
    linkSeriesProduct(db, ctx, fav.id, productId);
    expect(previewUndoImport(db, collectionId, batch.id).kept).toMatchObject([
      { type: 'product', id: productId, name: 'Ohio' },
      { type: 'series_entry', name: '#14 Ohio' },
    ]);
    undoImport(db, ctx, batch.id);
    expect(getProduct(db, collectionId, productId).deletedAt).toBeNull();
    expect(listSeriesEntries(db, collectionId, favourites.id)[0]?.productIds).toEqual([productId]);
    // It keeps the place the import gave it, too.
    expect(listSeriesEntries(db, collectionId, states1?.id as string)).toMatchObject([
      { number: '14', productIds: [productId] },
    ]);
  });
});

describe('undo after places were trashed (Antigravity X7)', () => {
  it('removes its link from a place now in the trash, so the catalog entry it made goes too', () => {
    const { db, ctx, collectionId } = setup();
    const { batch } = applyImport(db, ctx, {
      sheet: states([['Micro-Trains', '101', 'Ohio', 'State Cars', '14']]),
      mapping,
      sourceKind: 'csv',
    });
    const [series] = listReference(db, collectionId, 'series');
    const [ohio] = listSeriesEntries(db, collectionId, series?.id as string);
    const productId = ohio?.productIds[0] as string;
    deleteSeriesEntry(db, ctx, ohio?.id as string);
    expect(previewUndoImport(db, collectionId, batch.id).kept).toEqual([]);
    undoImport(db, ctx, batch.id);
    expect(getProduct(db, collectionId, productId).deletedAt).not.toBeNull();
  });

  it('still undoes when the series it filled is in the trash', () => {
    const { db, ctx, collectionId } = setup();
    const old = createReference(db, ctx, 'series', { name: 'State Cars' });
    const { batch } = applyImport(db, ctx, {
      sheet: states([['Micro-Trains', '101', 'Ohio', 'State Cars', '14']]),
      mapping,
      sourceKind: 'csv',
    });
    const [ohio] = listSeriesEntries(db, collectionId, old.id);
    deleteReference(db, ctx, 'series', old.id);
    undoImport(db, ctx, batch.id);
    expect(listSeriesEntries(db, collectionId, old.id, { includeTrashed: true })).toMatchObject([
      { id: ohio?.id, productIds: [] },
    ]);
    expect(listSeriesEntries(db, collectionId, old.id)).toEqual([]);
  });
});

describe('numbers with no letters or digits (Antigravity X8)', () => {
  it('"-" is no number: two different cars get places of their own, named after them', () => {
    const { db, ctx, collectionId } = setup();
    const s = states([
      ['Micro-Trains', '101', 'Ohio', 'State Cars', '-'],
      ['Micro-Trains', '102', 'Utah', 'State Cars', '---'],
    ]);
    expect(planImport(db, collectionId, s, mapping).series).toMatchObject({ newEntries: 2, links: 2 });
    applyImport(db, ctx, { sheet: s, mapping, sourceKind: 'csv' });
    const [series] = listReference(db, collectionId, 'series');
    expect(
      listSeriesEntries(db, collectionId, series?.id as string).map((e) => [e.number, e.label, e.productIds.length]),
    ).toEqual([
      [null, 'Ohio', 1],
      [null, 'Utah', 1],
    ]);
  });
});

describe('preview counts', () => {
  it('match what apply does: a bare "#" is no number, and one car can join two series', () => {
    const { db, ctx, collectionId } = setup();
    const mtl = createReference(db, ctx, 'manufacturer', { name: 'Micro-Trains' });
    createReference(db, ctx, 'series', { name: 'State Cars' });
    createReference(db, ctx, 'series', { name: 'Favourites' });
    createProduct(db, ctx, { category: 'rolling_stock', name: 'Ohio', manufacturerId: mtl.id, catalogNumber: '101' });
    const s = states([
      ['Micro-Trains', '200', 'Iowa', 'State Cars', '#'],
      ['Micro-Trains', '201', 'Iowa', 'State Cars', null],
      ['Micro-Trains', '101', 'Ohio', 'State Cars', '14'],
      ['Micro-Trains', '101', 'Ohio', 'Favourites', '1'],
    ]);
    const plan = planImport(db, collectionId, s, mapping);
    expect(plan.series).toMatchObject({ newEntries: 3, links: 4, linksToExisting: 2 });
    applyImport(db, ctx, { sheet: s, mapping, sourceKind: 'csv' });
    const byName = new Map(listReference(db, collectionId, 'series').map((r) => [r.name, r.id]));
    expect(
      listSeriesEntries(db, collectionId, byName.get('State Cars') as string).map((e) => [
        e.number,
        e.label,
        e.productIds.length,
      ]),
    ).toEqual([
      [null, 'Iowa', 2],
      ['14', 'Ohio', 1],
    ]);
    expect(listSeriesEntries(db, collectionId, byName.get('Favourites') as string)).toHaveLength(1);
  });
});

describe('undo and edits in the same millisecond as the import (W23)', () => {
  it('still sees an edit and a hand-added car made at the very instant of the import', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }); // the clock stands still
    const { db, ctx, collectionId } = setup();
    const mtl = createReference(db, ctx, 'manufacturer', { name: 'Micro-Trains' });
    const old = createReference(db, ctx, 'series', { name: 'Presidents' });
    const lincoln = createSeriesEntry(db, ctx, old.id, { number: '16', label: 'Lincoln' });
    const grant = createSeriesEntry(db, ctx, old.id, { number: '18', label: 'Grant' });
    for (const n of ['16', '18']) {
      createProduct(db, ctx, { category: 'rolling_stock', name: n, manufacturerId: mtl.id, catalogNumber: n });
    }
    const s = states([
      ['Micro-Trains', '16', 'Lincoln', 'Presidents', '16'],
      ['Micro-Trains', '18', 'Grant', 'Presidents', '18'],
    ]);
    const { batch } = applyImport(db, ctx, { sheet: s, mapping, sourceKind: 'csv' });
    updateSeriesEntry(db, ctx, lincoln.id, { label: 'Lincoln!', version: lincoln.version });
    const extra = createProduct(db, ctx, { category: 'rolling_stock', name: 'Extra', manufacturerId: mtl.id });
    linkSeriesProduct(db, ctx, grant.id, extra.product.id);
    const kept = previewUndoImport(db, collectionId, batch.id).kept.filter((k) => k.type === 'series_entry');
    expect(kept.map((k) => k.name).sort()).toEqual(['#16 Lincoln!', '#18 Grant']);
    undoImport(db, ctx, batch.id);
    // Lincoln keeps its car (edited); Grant keeps both (a car was added by hand).
    expect(listSeriesEntries(db, collectionId, old.id).map((e) => e.productIds.length)).toEqual([1, 2]);
  });

  it('removes a place it made when nothing happened since, even though the clock stood still', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const { db, ctx, collectionId } = setup();
    const { batch } = applyImport(db, ctx, {
      sheet: states([['Micro-Trains', '101', 'Ohio', 'State Cars', '14']]),
      mapping,
      sourceKind: 'csv',
    });
    expect(previewUndoImport(db, collectionId, batch.id).kept).toEqual([]);
    undoImport(db, ctx, batch.id);
    expect(listReference(db, collectionId, 'series')).toEqual([]);
  });

  it('keeps a hand-added car on a place the import made, in the same millisecond', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const { db, ctx, collectionId } = setup();
    const { batch } = applyImport(db, ctx, {
      sheet: states([['Micro-Trains', '101', 'Ohio', 'State Cars', '14']]),
      mapping,
      sourceKind: 'csv',
    });
    const [series] = listReference(db, collectionId, 'series');
    const entry = listSeriesEntries(db, collectionId, series?.id as string)[0];
    const mtl = listReference(db, collectionId, 'manufacturer')[0];
    const other = createProduct(db, ctx, { category: 'rolling_stock', name: 'Other', manufacturerId: mtl?.id });
    linkSeriesProduct(db, ctx, entry?.id as string, other.product.id);
    expect(previewUndoImport(db, collectionId, batch.id).kept.map((k) => k.name)).toContain('#14 Ohio');
  });
});
