import { readFileSync } from 'node:fs';
import { readSpreadsheet } from '@railtally/importers';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyImport,
  CoreError,
  createReference,
  getOrder,
  guessDcc,
  itemCost,
  listItems,
  listOrders,
  listProducts,
  listReference,
  planImport,
  splitProductLine,
  splitReportingMark,
  suggestField,
  undoImport,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const workbook = readSpreadsheet(
  new Uint8Array(readFileSync(new URL('../../../test-fixtures/model-rr-inventory.xlsx', import.meta.url))),
  'model-rr-inventory.xlsx',
);
const sheet = (name: string) => {
  const s = workbook.find((x) => x.name === name);
  if (!s) throw new Error(`no sheet ${name}`);
  return s;
};

const LOCOS = {
  headerRow: 1,
  firstColumn: 'A',
  lastColumn: 'I',
  defaults: { category: 'locomotive', status: 'owned' },
  columns: {
    A: { field: 'manufacturer' },
    B: { field: 'catalogNumber' },
    C: { field: 'productName' },
    D: { field: 'roadName' },
    E: { field: 'roadNumber' },
    F: { field: 'dccStatus' },
    G: { field: 'ignore' },
    H: { field: 'cost' },
    I: { field: 'notes' },
  },
};

const LOCO_PREORDERS = {
  headerRow: 2,
  firstColumn: 'L',
  lastColumn: 'W',
  defaults: { category: 'locomotive', status: 'preordered' },
  columns: {
    L: { field: 'manufacturer' },
    M: { field: 'catalogNumber' },
    N: { field: 'productName' },
    O: { field: 'roadName' },
    P: { field: 'roadNumber' },
    Q: { field: 'dccStatus' },
    R: { field: 'cost' },
    S: { field: 'deposit' },
    U: { field: 'eta' },
    V: { field: 'vendor' },
    W: { field: 'orderNumber' },
  },
};

const CARS = {
  headerRow: 1,
  firstColumn: 'A',
  lastColumn: 'N',
  defaults: { category: 'rolling_stock', status: 'owned' },
  columns: {
    A: { field: 'manufacturer' },
    B: { field: 'catalogNumber' },
    C: { field: 'carType' },
    D: { field: 'roadName' },
    E: { field: 'roadNumber' },
    F: { field: 'axleLength' },
    H: { field: 'capacity' },
    I: { field: 'wheelDiameter' },
    J: { field: 'wheelType' },
    K: { field: 'resistorWheels' },
    M: { field: 'cost' },
    N: { field: 'notes' },
  },
};

/** The sheet's own total of a cost column over the same rows, in cents. */
function sheetTotal(name: string, col: number, fromRow: number, keyCol: number): number {
  return Math.round(
    sheet(name)
      .rows.slice(fromRow)
      .filter((r) => r[keyCol] !== null)
      .reduce((a, r) => a + (typeof r[col] === 'number' ? (r[col] as number) : 0), 0) * 100,
  );
}

describe('parsing helpers', () => {
  it('splits product lines, reporting marks and DCC wording', () => {
    expect(splitProductLine('Master 40004747')).toEqual({ line: 'Master', number: '40004747' });
    expect(splitProductLine('N601019')).toEqual({ line: null, number: 'N601019' });
    expect(splitProductLine('176-8521')).toEqual({ line: null, number: '176-8521' });
    expect(splitReportingMark('First Union Rail (FURX)')).toEqual({ name: 'First Union Rail', mark: 'FURX' });
    expect(guessDcc('Built-in w/sound')).toBe('dcc_sound');
    expect(guessDcc('DCC ready')).toBe('dcc_ready');
    expect(suggestField('Extended Cost')).toBe('cost');
    expect(suggestField('Unit Cost')).toBe('ignore');
    expect(suggestField('Model Number')).toBe('catalogNumber');
    expect(suggestField('Preorder Vendor')).toBe('vendor');
  });
});

describe('importing the sample workbook', () => {
  it('previews locomotives without writing anything', () => {
    const { db, collectionId } = setup();
    const plan = planImport(db, collectionId, sheet('Locomotives'), LOCOS);
    expect(plan.counts.items).toBe(10);
    expect(plan.rows[0]).toMatchObject({
      productLine: 'Master',
      catalogNumber: '40004747',
      dccStatus: 'dcc_sound',
      costMinor: 18301,
    });
    expect(plan.newReferences.map((r) => r.kind)).toContain('manufacturer');
    expect(listItems(db, collectionId)).toHaveLength(0);
  });

  it('imports owned locomotives with costs equal to the Extended Cost column', () => {
    const { db, ctx, collectionId } = setup();
    const { batch, plan } = applyImport(db, ctx, {
      sheet: sheet('Locomotives'),
      mapping: LOCOS,
      sourceKind: 'xlsx',
      sourceFilename: 'model-rr-inventory.xlsx',
    });
    expect(batch.status).toBe('applied');
    const items = listItems(db, collectionId);
    expect(items).toHaveLength(10);
    const costs = items.map((i) => itemCost(db, collectionId, i.id).totalMinor ?? 0);
    const sum = costs.reduce((a, b) => a + b, 0);
    // Each item rounds to the cent, so the total may differ from the sheet by under a cent per row.
    expect(Math.abs(sum - sheetTotal('Locomotives', 7, 1, 0))).toBeLessThanOrEqual(items.length);
    expect(sum).toBe(plan.totalCostMinor);
    const [opening] = listOrders(db, collectionId);
    expect(getOrder(db, collectionId, opening?.id ?? '')).toMatchObject({ status: 'complete', warnings: [] });
    expect(listReference(db, collectionId, 'product_line').map((l) => l.name)).toContain('Master');
  });

  it('reuses list entries that already exist (Atlas and its Master line, from the starter lists)', () => {
    const { db, ctx, collectionId } = setup();
    const atlas = createReference(db, ctx, 'manufacturer', { name: 'Atlas' });
    const master = createReference(db, ctx, 'product_line', { name: 'Master', manufacturerId: atlas.id });
    applyImport(db, ctx, { sheet: sheet('Locomotives'), mapping: LOCOS, sourceKind: 'xlsx' });
    expect(listReference(db, collectionId, 'product_line').map((l) => l.id)).toEqual([master.id]);
    expect(listProducts(db, collectionId).filter((p) => p.productLineId === master.id).length).toBeGreaterThan(5);
  });

  it('gives every row the chosen scale when the sheet has no Scale column', () => {
    const { db, ctx, collectionId } = setup();
    const n = createReference(db, ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
    applyImport(db, ctx, {
      sheet: sheet('Locomotives'),
      mapping: { ...LOCOS, defaults: { ...LOCOS.defaults, scaleId: n.id } },
      sourceKind: 'xlsx',
    });
    expect(listProducts(db, collectionId).every((p) => p.scaleId === n.id)).toBe(true);
  });

  it('imports preorders with ETA, seller, order number and deposits', () => {
    const { db, ctx, collectionId } = setup();
    applyImport(db, ctx, { sheet: sheet('Locomotives'), mapping: LOCO_PREORDERS, sourceKind: 'xlsx' });
    const pre = listItems(db, collectionId, { status: ['preordered'] });
    expect(pre.length).toBeGreaterThanOrEqual(5);
    expect(pre.every((i) => i.etaPrecision === 'month' && i.etaOn?.endsWith('-01'))).toBe(true);
    const orders = listOrders(db, collectionId);
    expect(orders.every((o) => o.status === 'open' && o.retailerId)).toBe(true);
    const withDeposit = orders.map((o) => getOrder(db, collectionId, o.id)).find((o) => o.payments.length > 0);
    expect(withDeposit?.payments[0]).toMatchObject({ kind: 'deposit' });
    expect(withDeposit?.balanceDueMinor).toBeLessThan(withDeposit?.totalMinor ?? 0);
  });

  it('lists the list entries it added, once each, so they can be finished off', () => {
    const { db, ctx } = setup();
    createReference(db, ctx, 'manufacturer', { name: 'Atlas' });
    const { createdReferences } = applyImport(db, ctx, {
      sheet: sheet('Locomotives'),
      mapping: LOCO_PREORDERS,
      sourceKind: 'xlsx',
    });
    const roads = createdReferences.filter((r) => r.kind === 'road_name').map((r) => r.name);
    expect(roads).toContain('Patapsco and Back Rivers');
    expect(new Set(createdReferences.map((r) => r.id)).size).toBe(createdReferences.length);
    // Entries that were already in the lists (Atlas) are not offered.
    expect(createdReferences.some((r) => r.kind === 'manufacturer' && r.name === 'Atlas')).toBe(false);
  });

  it('imports rolling stock: one product for the 17 identical hoppers, wheels and axles as details', () => {
    const { db, ctx, collectionId } = setup();
    const { plan } = applyImport(db, ctx, { sheet: sheet('Rolling Stock'), mapping: CARS, sourceKind: 'xlsx' });
    const items = listItems(db, collectionId);
    expect(items).toHaveLength(plan.counts.items);
    const hoppers = items.filter((i) => i.currentRoadNumber === '76430');
    expect(hoppers).toHaveLength(17);
    expect(new Set(hoppers.map((h) => h.productId)).size).toBe(1);
    expect(listProducts(db, collectionId).length).toBeLessThan(items.length);
    const sum = items.reduce((a, i) => a + (itemCost(db, collectionId, i.id).totalMinor ?? 0), 0);
    expect(Math.abs(sum - sheetTotal('Rolling Stock', 12, 1, 0))).toBeLessThanOrEqual(items.length);
    expect(listReference(db, collectionId, 'wheel_type').map((w) => w.name)).toEqual(
      expect.arrayContaining(['Plastic']),
    );
  });

  it('undoes an import completely, and refuses twice', () => {
    const { db, ctx, collectionId } = setup();
    const { batch } = applyImport(db, ctx, { sheet: sheet('Locomotives'), mapping: LOCOS, sourceKind: 'xlsx' });
    const makersBefore = listReference(db, collectionId, 'manufacturer').length;
    const result = undoImport(db, ctx, batch.id);
    expect(result.removed).toBeGreaterThan(10);
    expect(listItems(db, collectionId)).toEqual([]);
    expect(listOrders(db, collectionId)).toEqual([]);
    expect(listProducts(db, collectionId)).toEqual([]);
    expect(listReference(db, collectionId, 'manufacturer').length).toBeLessThan(makersBefore);
    let code: string | null = null;
    try {
      undoImport(db, ctx, batch.id);
    } catch (e) {
      code = e instanceof CoreError ? e.code : 'other';
    }
    expect(code).toBe('validation_failed');
  });
});
