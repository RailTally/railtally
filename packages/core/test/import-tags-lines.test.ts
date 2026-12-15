// Tags and Product line columns in a spreadsheet import (2026-12-14): a themed series (state
// cars, president cars) gets one tag instead of a road name per car.

import { afterEach, describe, expect, it } from 'vitest';
import {
  applyImport,
  createReference,
  getItem,
  getProduct,
  getReference,
  listItems,
  planImport,
  splitTags,
  suggestField,
  undoImport,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const sheet = {
  name: 'State cars',
  rows: [
    ['Manufacturer', 'Product line', 'Model', 'Tags', 'Cost'],
    ['Micro-Trains', 'State Cars', 'Boxcar - Ohio', 'State cars; Display', 25],
    ['Micro-Trains', 'State Cars', 'Boxcar - Utah', 'state cars, display, State Cars', 25],
    [null, 'Lonely Line', 'Boxcar - Iowa', null, 25],
  ],
};
const mapping = (values: Record<string, string | null> = {}) => ({
  headerRow: 1,
  firstColumn: 'A',
  lastColumn: 'E',
  defaults: { category: 'rolling_stock', status: 'owned' },
  columns: {
    A: { field: 'manufacturer' },
    B: { field: 'productLine' },
    C: { field: 'productName' },
    D: { field: 'tags', values },
    E: { field: 'cost' },
  },
});

describe('Tags and Product line import columns', () => {
  it('guesses both from their headers', () => {
    expect(suggestField('Tags')).toBe('tags');
    expect(suggestField('Labels')).toBe('tags');
    expect(suggestField('Product line')).toBe('productLine');
    expect(suggestField('Line')).toBe('productLine');
  });

  it('splits a tags cell on commas, semicolons and line breaks', () => {
    expect(splitTags('State cars; Display,  N scale\nGift ')).toEqual(['State cars', 'Display', 'N scale', 'Gift']);
    expect(splitTags(' , ;')).toEqual([]);
    expect(splitTags(null)).toEqual([]);
  });

  it('plans each new tag once and warns about a product line without a maker', () => {
    const { db, collectionId } = setup();
    const plan = planImport(db, collectionId, sheet, mapping());
    const tags = plan.newReferences.filter((r) => r.kind === 'tag').map((r) => r.name);
    expect(tags).toEqual(['State cars', 'Display']);
    // "State Cars" twice in one cell is one tag.
    expect(plan.rows[1]?.tags).toHaveLength(2);
    expect(plan.rows[0]?.productLine).toBe('State Cars');
    expect(plan.rows[2]?.warnings.join(' ')).toContain('Lonely Line');
  });

  it('puts the tags on the items and the line on the catalog entry; undo takes both away', () => {
    const { db, ctx, collectionId } = setup();
    const { batch } = applyImport(db, ctx, { sheet, mapping: mapping(), sourceKind: 'xlsx' });
    const items = listItems(db, collectionId).map((i) => getItem(db, collectionId, i.id));
    expect(items).toHaveLength(3);
    const named = (name: string) =>
      items.find((i) => i.productId !== null && getProduct(db, collectionId, i.productId).name === name);
    const ohio = named('Boxcar - Ohio');
    const iowa = named('Boxcar - Iowa');
    expect(ohio?.tagIds).toHaveLength(2);
    const tagNames = (ohio?.tagIds ?? []).map((id) => getReference(db, collectionId, 'tag', id).name).sort();
    expect(tagNames).toEqual(['Display', 'State cars']);

    const product = getProduct(db, collectionId, ohio?.productId as string);
    expect(product.productLineId).not.toBeNull();
    expect(getReference(db, collectionId, 'product_line', product.productLineId as string).name).toBe('State Cars');
    // No maker: the line is left off.
    expect(getProduct(db, collectionId, iowa?.productId as string).productLineId).toBeNull();

    undoImport(db, ctx, batch.id);
    expect(listItems(db, collectionId)).toHaveLength(0);
    expect(getReference(db, collectionId, 'tag', ohio?.tagIds[0] as string).deletedAt).not.toBeNull();
  });

  it('uses an existing tag, or the one chosen in the preview, for every spelling of that text', () => {
    const { db, ctx, collectionId } = setup();
    const display = createReference(db, ctx, 'tag', { name: 'Display' });
    const series = createReference(db, ctx, 'tag', { name: 'MTL state series' });
    const plan = planImport(db, collectionId, sheet, mapping({ 'State cars': series.id }));
    expect(plan.newReferences.filter((r) => r.kind === 'tag')).toEqual([]);
    applyImport(db, ctx, {
      sheet,
      mapping: mapping({ 'State cars': series.id }),
      sourceKind: 'xlsx',
    });
    const tagged = listItems(db, collectionId)
      .map((i) => getItem(db, collectionId, i.id))
      .filter((i) => i.tagIds.length > 0);
    expect(tagged).toHaveLength(2);
    for (const item of tagged) expect([...item.tagIds].sort()).toEqual([display.id, series.id].sort());
  });
});

describe('a choice made in the import preview', () => {
  it('covers the other spellings of that text, for makers and road names too', () => {
    const { db, ctx, collectionId } = setup();
    const mtl = createReference(db, ctx, 'manufacturer', { name: 'Micro-Trains Line' });
    const sf = createReference(db, ctx, 'road_name', { name: 'Atchison, Topeka & Santa Fe', kind: 'class1' });
    const cars = {
      name: 'Cars',
      rows: [
        ['Maker', 'Road', 'Model'],
        ['MTL', 'Santa Fe', 'Boxcar'],
        ['mtl', 'SANTA FE', 'Hopper'],
      ],
    };
    const plan = planImport(db, collectionId, cars, {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'C',
      defaults: { category: 'rolling_stock', status: 'owned' },
      columns: {
        A: { field: 'manufacturer', values: { MTL: mtl.id } },
        B: { field: 'roadName', values: { 'Santa Fe': sf.id } },
        C: { field: 'productName' },
      },
    });
    expect(plan.newReferences).toEqual([]);
    expect(plan.rows.map((r) => [r.manufacturer, r.roadName])).toEqual([
      [{ id: mtl.id }, { id: sf.id }],
      [{ id: mtl.id }, { id: sf.id }],
    ]);
  });
});

describe('import review fixes (Codex 2026-12-14)', () => {
  const base = {
    headerRow: 1,
    firstColumn: 'A',
    lastColumn: 'D',
    defaults: { category: 'rolling_stock', status: 'owned' },
    columns: {
      A: { field: 'manufacturer' },
      B: { field: 'catalogNumber' },
      C: { field: 'productLine' },
      D: { field: 'tags' },
    },
  };

  it('a product line on a later row of the same catalog entry is kept; a different one is reported', () => {
    const { db, ctx, collectionId } = setup();
    const rows = [
      ['Maker', 'Number', 'Line', 'Tags'],
      ['Zeta Models', '100', null, null],
      ['Zeta Models', '100', 'State Cars', null],
      ['Zeta Models', '100', 'Other Line', null],
    ];
    const plan = planImport(db, collectionId, { name: 'S', rows }, base);
    expect(plan.rows.map((r) => r.productLine)).toEqual(['State Cars', 'State Cars', 'State Cars']);
    expect(plan.rows[2]?.warnings.join(' ')).toContain('Other Line');
    applyImport(db, ctx, { sheet: { name: 'S', rows }, mapping: base, sourceKind: 'csv' });
    const [item] = listItems(db, collectionId);
    const product = getProduct(db, collectionId, item?.productId as string);
    expect(getReference(db, collectionId, 'product_line', product.productLineId as string).name).toBe('State Cars');
  });

  it('a name too long for the lists is left empty with a warning instead of failing the import', () => {
    const { db, ctx, collectionId } = setup();
    const long = 'x'.repeat(121);
    const rows = [
      ['Maker', 'Number', 'Line', 'Tags'],
      ['Zeta Models', '100', long, `Fine; ${long}`],
      ['Zeta Models', '200', null, null],
    ];
    const plan = planImport(db, collectionId, { name: 'S', rows }, base);
    expect(plan.rows[0]?.productLine).toBeNull();
    expect(plan.rows[0]?.tags).toEqual([{ new: 'Fine' }]);
    expect(plan.rows[0]?.warnings.filter((w) => w.includes('120'))).toHaveLength(2);
    expect(plan.newReferences.map((r) => r.name)).not.toContain(long);
    applyImport(db, ctx, { sheet: { name: 'S', rows }, mapping: base, sourceKind: 'csv' });
    expect(listItems(db, collectionId)).toHaveLength(2);
  });
});

describe('import review fixes, round 2 (Codex 2026-12-14)', () => {
  it('two different too-long makers with one number stay two catalog entries; a too-long axle length is left empty', () => {
    const { db, ctx, collectionId } = setup();
    const a = `A${'x'.repeat(130)}`;
    const b = `B${'x'.repeat(130)}`;
    const rows = [
      ['Maker', 'Number', 'Axle'],
      [a, '100', `odd ${'y'.repeat(130)}`],
      [b, '100', null],
    ];
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'C',
      defaults: { category: 'rolling_stock', status: 'owned' },
      columns: { A: { field: 'manufacturer' }, B: { field: 'catalogNumber' }, C: { field: 'axleLength' } },
    };
    const plan = planImport(db, collectionId, { name: 'S', rows }, mapping);
    expect(plan.counts.newProducts).toBe(2);
    expect(plan.rows[0]?.axleLength).toBeNull();
    expect(plan.newReferences).toEqual([]);
    applyImport(db, ctx, { sheet: { name: 'S', rows }, mapping, sourceKind: 'csv' });
    const productIds = new Set(listItems(db, collectionId).map((i) => i.productId));
    expect(productIds.size).toBe(2);
  });

  it('a maker left empty on purpose groups like a blank one', () => {
    const { db, collectionId } = setup();
    const rows = [
      ['Maker', 'Number'],
      ['Unknown shop', '100'],
      [null, '100'],
    ];
    const plan = planImport(
      db,
      collectionId,
      { name: 'S', rows },
      {
        headerRow: 1,
        firstColumn: 'A',
        lastColumn: 'B',
        defaults: { category: 'rolling_stock', status: 'owned' },
        columns: { A: { field: 'manufacturer', values: { 'Unknown shop': null } }, B: { field: 'catalogNumber' } },
      },
    );
    expect(plan.rows[0]?.productKey).toBe(plan.rows[1]?.productKey);
  });
});

describe('import planning fixes (Antigravity 2026-12-15, U1-U4)', () => {
  const columns = (extra: Record<string, unknown> = {}) => ({
    headerRow: 1,
    firstColumn: 'A',
    lastColumn: 'D',
    defaults: { category: 'rolling_stock', status: 'owned' },
    columns: {
      A: { field: 'manufacturer' },
      B: { field: 'catalogNumber' },
      C: { field: 'productLine' },
      D: { field: 'tags' },
      ...extra,
    },
  });

  it('drops a product line whose maker is left empty or refused, with a warning (U1)', () => {
    const { db, ctx, collectionId } = setup();
    const rows = [
      ['Maker', 'Number', 'Line', 'Tags'],
      ['Unknown shop', '100', 'State Cars', null],
      ['x'.repeat(130), '200', 'State Cars', null],
    ];
    const mapping = columns({ A: { field: 'manufacturer', values: { 'Unknown shop': null } } });
    const plan = planImport(db, collectionId, { name: 'S', rows }, mapping);
    expect(plan.rows.map((r) => r.productLine)).toEqual([null, null]);
    for (const r of plan.rows) expect(r.warnings.join(' ')).toContain('State Cars');
    // A line split off the number with no maker goes the same way.
    const split = planImport(
      db,
      collectionId,
      {
        name: 'S',
        rows: [
          ['Maker', 'Number'],
          [null, 'State Cars 100'],
        ],
      },
      {
        headerRow: 1,
        firstColumn: 'A',
        lastColumn: 'B',
        splitProductLine: true,
        defaults: { category: 'rolling_stock', status: 'owned' },
        columns: { A: { field: 'manufacturer' }, B: { field: 'catalogNumber' } },
      },
    );
    expect(split.rows[0]?.productLine ?? null).toBeNull();
    applyImport(db, ctx, { sheet: { name: 'S', rows }, mapping, sourceKind: 'csv' });
    expect(listItems(db, collectionId)).toHaveLength(2);
  });

  it('a preview choice covers "0.544" and "0.544 in", and a road name with and without its mark (U2)', () => {
    const { db, collectionId } = setup();
    const rows = [
      ['Axle', 'Road'],
      ['0.544', 'First Union Rail (FURX)'],
      ['0.544 in', 'First Union Rail'],
    ];
    const plan = planImport(
      db,
      collectionId,
      { name: 'S', rows },
      {
        headerRow: 1,
        firstColumn: 'A',
        lastColumn: 'B',
        defaults: { category: 'rolling_stock', status: 'owned' },
        columns: {
          A: { field: 'axleLength', values: { '0.544': null } },
          B: { field: 'roadName', values: { 'First Union Rail (FURX)': null } },
        },
      },
    );
    expect(plan.rows.map((r) => [r.axleLength, r.roadName])).toEqual([
      [null, null],
      [null, null],
    ]);
    expect(plan.newReferences).toEqual([]);
  });

  it('a list value with no letters or numbers is left empty, not a crash at apply (U3)', () => {
    const { db, ctx, collectionId } = setup();
    const rows = [
      ['Maker', 'Number', 'Line', 'Tags'],
      ['Zeta Models', '100', '-', 'State cars, -'],
    ];
    const plan = planImport(db, collectionId, { name: 'S', rows }, columns());
    expect(plan.rows[0]?.productLine).toBeNull();
    expect(plan.rows[0]?.tags).toEqual([{ new: 'State cars' }]);
    expect(plan.rows[0]?.warnings.join(' ')).toContain('no letters or numbers');
    applyImport(db, ctx, { sheet: { name: 'S', rows }, mapping: columns(), sourceKind: 'csv' });
    expect(listItems(db, collectionId)).toHaveLength(1);
  });

  it('a tag past the limit isn’t listed as a new entry (U4)', () => {
    const { db, collectionId } = setup();
    const tags = Array.from({ length: 51 }, (_, i) => `Tag ${i + 1}`).join(', ');
    const plan = planImport(
      db,
      collectionId,
      {
        name: 'S',
        rows: [
          ['Maker', 'Number', 'Line', 'Tags'],
          ['Zeta Models', '100', null, tags],
        ],
      },
      columns(),
    );
    expect(plan.rows[0]?.tags).toHaveLength(50);
    expect(plan.newReferences.filter((r) => r.kind === 'tag')).toHaveLength(50);
    expect(plan.newReferences.map((r) => r.name)).not.toContain('Tag 51');
  });

  it('a preview choice for one mark never overrides a road found by another mark (H2)', () => {
    const { db, ctx, collectionId } = setup();
    const bbb = createReference(db, ctx, 'road_name', { name: 'Big Bend Belt', reportingMark: 'BBB', kind: 'class1' });
    const rows = [['Road'], ['Example Rail (AAA)'], ['Example Rail (BBB)']];
    const plan = planImport(
      db,
      collectionId,
      { name: 'S', rows },
      {
        headerRow: 1,
        firstColumn: 'A',
        lastColumn: 'A',
        defaults: { category: 'rolling_stock', status: 'owned' },
        columns: { A: { field: 'roadName', values: { 'Example Rail (AAA)': null } } },
      },
    );
    expect(plan.rows.map((r) => r.roadName)).toEqual([null, { id: bbb.id }]);
  });
});
