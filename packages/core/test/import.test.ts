import { readFileSync } from 'node:fs';
import { manufacturers } from '@railtally/db/schema';
import { readSpreadsheet } from '@railtally/importers';
import { suggestFields } from '@railtally/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyImport,
  CoreError,
  clearImportHistory,
  createReference,
  getOrder,
  guessDcc,
  guessEntry,
  itemCost,
  listImportBatches,
  listItems,
  listOrders,
  listProducts,
  listReference,
  planImport,
  splitProductLine,
  splitReportingMark,
  suggestField,
  textDate,
  undoImport,
  updateSettings,
  usDate,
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
    // When it was paid is a date, and the real price column still gets the price (Codex review #31).
    expect(suggestField('Date Paid')).toBe('acquiredOn');
    expect(suggestFields(['Date Paid', 'Price'])).toEqual(['acquiredOn', 'cost']);
  });
});

describe('best guesses for descriptive car types', () => {
  const types = [
    { id: 'box', name: 'Boxcar', aliases: ['Box car'] },
    { id: 'tank', name: 'Tank car', aliases: ['Tanker'] },
    { id: 'hop', name: 'Open hopper', aliases: ['Hopper'] },
    { id: 'cov', name: 'Covered hopper', aliases: [] },
    { id: 'flat', name: 'Flatcar', aliases: ['Flat car'] },
    { id: 'bulk', name: 'Bulkhead flatcar', aliases: ['Bulkhead flat'] },
    { id: 'mow', name: 'Maintenance-of-way car', aliases: ['MOW', 'Snow plow'] },
  ];
  const guess = (raw: string) => guessEntry(raw, types)?.id ?? null;

  it('finds the type inside a longer description', () => {
    expect(guess("50' Box Car")).toBe('box');
    expect(guess("NSC 50' Plug Door Box Car")).toBe('box');
    expect(guess('Kaolin Tank Car')).toBe('tank');
    expect(guess('Trinity 25,500 Gallon Tank Car')).toBe('tank');
    expect(guess('Pulpwood Flatcar')).toBe('flat');
    expect(guess('Russell Snow Plow')).toBe('mow');
  });

  it('picks a sub-type when the description names one', () => {
    const withSubs = [
      ...types,
      { id: 'box50', name: "50' boxcar", aliases: ["50' box car"] },
      { id: 'plug', name: 'Plug door boxcar', aliases: ['Plug-door boxcar'] },
    ];
    const g = (raw: string) => guessEntry(raw, withSubs)?.id ?? null;
    expect(g("50' Box Car")).toBe('box50');
    expect(g('Athearn Plug Door Boxcar')).toBe('plug');
    expect(g('Box car')).toBe('box');
  });

  it('prefers the longest match and forgives a one-letter typo', () => {
    expect(guess('Thrall 4750 Covered Hopper')).toBe('cov');
    expect(guess('100 Ton Hopper')).toBe('hop');
    expect(guess("61' Bulkhead Flad Car")).toBe('bulk');
  });

  it('guesses nothing when no type is named', () => {
    expect(guess('SD40-2')).toBeNull();
    expect(guess('Combo')).toBeNull();
  });
});

describe('header guesses for a whole row', () => {
  it('uses Nominal Length for the axle length and sends the measured one to the notes', () => {
    expect(suggestFields(['Car Type', 'Axle Length', 'Nominal Length', 'Notes'])).toEqual([
      'carType',
      'axleMeasured',
      'axleLength',
      'notes',
    ]);
    expect(suggestFields(['Axle Length', 'Notes'])).toEqual(['axleLength', 'notes']);
    expect(suggestFields(['Notes', 'Comments'])).toEqual(['notes', 'ignore']);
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
    // Owned rows keep their cost on the item: no "opening balance" order, no date bought.
    expect(listOrders(db, collectionId)).toEqual([]);
    expect(plan.counts.orders).toBe(0);
    expect(items.every((i) => i.acquiredOn === null)).toBe(true);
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

  it("records each preorder row's deposit against its own item, so two on one order each show their balance", () => {
    const { db, ctx, collectionId } = setup();
    const twoU23Bs = {
      name: 'Preorders',
      rows: [
        ['Maker', 'Name', 'Road number', 'Cost', 'Deposit', 'Seller', 'Order'],
        ['Atlas', 'U23B', '2203', 209.99, null, 'Trainworld', '001313548'],
        ['Atlas', 'U23B', '2209', 209.99, 50, 'Trainworld', '001313548'],
      ],
    };
    applyImport(db, ctx, {
      sheet: twoU23Bs,
      mapping: {
        headerRow: 1,
        firstColumn: 'A',
        lastColumn: 'G',
        defaults: { category: 'locomotive', status: 'preordered' },
        columns: {
          A: { field: 'manufacturer' },
          B: { field: 'productName' },
          C: { field: 'roadNumber' },
          D: { field: 'cost' },
          E: { field: 'deposit' },
          F: { field: 'vendor' },
          G: { field: 'orderNumber' },
        },
      },
      sourceKind: 'csv',
    });
    const [only] = listOrders(db, collectionId);
    const order = getOrder(db, collectionId, only?.id ?? '');
    expect(order.lines).toHaveLength(2);
    expect(order.payments).toHaveLength(1);
    expect(order.balanceDueMinor).toBe(36998);
    const items = listItems(db, collectionId);
    const owedOn = (road: string) =>
      order.lines.find((l) => l.itemId === items.find((i) => i.currentRoadNumber === road)?.id)?.balanceDueMinor;
    expect(owedOn('2203')).toBe(20999);
    expect(owedOn('2209')).toBe(15999);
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

  it('offers best-guess car types to check, and a choice for the text settles it', () => {
    const { db, ctx, collectionId } = setup();
    const box = createReference(db, ctx, 'car_type', { name: 'Boxcar', aliases: ['Box car'] });
    const tank = createReference(db, ctx, 'car_type', { name: 'Tank car' });
    const plan = planImport(db, collectionId, sheet('Rolling Stock'), CARS);
    const guessed = Object.fromEntries(plan.guessedReferences.map((g) => [g.raw, g.id]));
    expect(guessed["50' Box Car"]).toBe(box.id);
    expect(guessed['Kaolin Tank Car']).toBe(tank.id);
    expect(plan.newReferences.some((r) => r.raw === "50' Box Car")).toBe(false);
    const row = plan.rows.find((r) => r.carType && 'id' in r.carType && r.carType.id === box.id);
    // The description is kept as the item's name.
    expect(row?.productName).toMatch(/Box Car/);

    const chosen = { ...CARS, columns: { ...CARS.columns, C: { field: 'carType', values: { "50' Box Car": 'new' } } } };
    const again = planImport(db, collectionId, sheet('Rolling Stock'), chosen);
    expect(again.guessedReferences.some((g) => g.raw === "50' Box Car")).toBe(false);
    expect(again.newReferences.some((r) => r.raw === "50' Box Car")).toBe(true);
  });

  it('matches Nominal Length to the 0.540/0.553 entries and keeps the measured length in the notes', () => {
    const { db, ctx, collectionId } = setup();
    const a540 = createReference(db, ctx, 'axle_length', { name: '0.540 in', aliases: ['0.54'] });
    const a553 = createReference(db, ctx, 'axle_length', { name: '0.553 in' });
    const mapping = {
      ...CARS,
      columns: { ...CARS.columns, F: { field: 'axleMeasured' }, G: { field: 'axleLength' } },
    };
    const plan = planImport(db, collectionId, sheet('Rolling Stock'), mapping);
    expect(plan.newReferences.filter((r) => r.kind === 'axle_length')).toEqual([]);
    const ids = new Set(plan.rows.flatMap((r) => (r.axleLength && 'id' in r.axleLength ? [r.axleLength.id] : [])));
    expect([...ids].sort()).toEqual([a540.id, a553.id].sort());
    expect(plan.rows[0]?.notes).toMatch(/Measured axle length: 0\.559 in/);
  });

  it('reads a Date bought column into the date acquired', () => {
    const { db, ctx, collectionId } = setup();
    const rows = [
      ['Manufacturer', 'Model', 'Cost', 'Bought'],
      ['Atlas', 'GP38-2', 120, '3/14/2024'],
      ['Atlas', 'SD40-2', 140, 45000],
      ['Atlas', 'C44-9W', 160, 'last spring'],
    ];
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'D',
      defaults: { category: 'locomotive', status: 'owned' },
      columns: {
        A: { field: 'manufacturer' },
        B: { field: 'productName' },
        C: { field: 'cost' },
        D: { field: suggestField('Date bought') === 'acquiredOn' ? 'acquiredOn' : 'ignore' },
      },
    };
    const { plan } = applyImport(db, ctx, { sheet: { name: 'S', rows }, mapping, sourceKind: 'csv' });
    expect(plan.rows.map((r) => r.acquiredOn)).toEqual(['2024-03-14', '2023-03-15', null]);
    expect(plan.rows[2]?.warnings.join(' ')).toMatch(/Date bought "last spring" not understood/);
    const dates = listItems(db, collectionId).map((i) => i.acquiredOn);
    expect(dates.sort()).toEqual([null, '2023-03-15', '2024-03-14'].sort());
  });

  it('reads a Category column: scenery, vehicles, figures, accessories, containers as rolling stock (data-model §13 2026-12-09)', () => {
    const { db, collectionId } = setup();
    const rows = [
      ['Model', 'Category'],
      ['Deciduous trees', 'Trees'],
      ['Field grass', 'Ground cover'],
      ['Rock molds', 'Scenery'],
      ['Track workers', 'Figures'],
      ['Street lights', 'Accessories'],
      ['Boxcar', 'Freight car'],
      ['Pickup truck', 'Road vehicles'],
      ['Delivery van', 'Automobiles'],
      ['Cows', 'Animals'],
      ['53ft container', 'Intermodal containers'],
      ['Piggyback trailer', 'Trailers'],
      ['Office car', 'Business car'],
      ['School bus', 'Buses'],
      ['Transit bus', 'Busses'],
      ['Mystery box', ''],
    ];
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'B',
      defaults: { category: 'locomotive', status: 'owned' },
      columns: { A: { field: 'productName' }, B: { field: 'category' } },
    };
    const plan = planImport(db, collectionId, { name: 'S', rows }, mapping);
    expect(plan.rows.map((r) => r.category)).toEqual([
      'scenery',
      'scenery',
      'scenery',
      'figure',
      'accessory',
      'rolling_stock',
      'vehicle',
      'vehicle',
      'figure',
      'rolling_stock',
      'rolling_stock',
      'rolling_stock',
      'vehicle',
      'vehicle',
      'locomotive',
    ]);
  });

  it('lists each different Category/Status/DCC text with what it is read as, and a choice settles it', () => {
    const { db, collectionId } = setup();
    const rows = [
      ['Model', 'Kind', 'Have it?', 'DCC'],
      ['GP38-2', 'Loco', 'Got it', 'Sound'],
      ['SD40-2', 'Loco', 'Got it', 'Mystery'],
      ['Boxcar', 'Freight car', 'Ordered', ''],
      ['Shed', 'Shed', 'Got it', ''],
    ];
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'D',
      defaults: { category: 'rolling_stock', status: 'owned' },
      columns: {
        A: { field: 'productName' },
        B: { field: 'category' },
        C: { field: 'status' },
        D: { field: 'dccStatus' },
      },
    } as const;
    const plan = planImport(db, collectionId, { name: 'S', rows }, mapping);
    const byText = Object.fromEntries(plan.listValues.map((v) => [`${v.field}:${v.raw}`, v]));
    expect(byText['category:Loco']).toMatchObject({ count: 2, value: 'locomotive', how: 'guessed' });
    expect(byText['category:Shed']).toMatchObject({ count: 1, value: null, how: 'unknown' });
    // "Got it" isn't a word RailTally knows for owned.
    expect(byText['status:Got it']).toMatchObject({ count: 3, value: null, how: 'unknown' });
    expect(byText['status:Ordered']).toMatchObject({ value: 'preordered', how: 'guessed' });
    expect(byText['dccStatus:Mystery']).toMatchObject({ value: null, how: 'unknown' });
    expect(plan.rows[3]?.category).toBe('rolling_stock'); // the default

    const chosen = {
      ...mapping,
      columns: {
        ...mapping.columns,
        B: { field: 'category', values: { Shed: 'structure' } },
        C: { field: 'status', values: { 'Got it': 'owned' } },
        D: { field: 'dccStatus', values: { Mystery: null } },
      },
    };
    const again = planImport(db, collectionId, { name: 'S', rows }, chosen);
    expect(again.rows[3]?.category).toBe('structure');
    expect(again.listValues.find((v) => v.raw === 'Shed')).toMatchObject({ value: 'structure', how: 'chosen' });
    expect(again.listValues.find((v) => v.raw === 'Mystery')).toMatchObject({ value: null, how: 'chosen' });
    expect(again.rows.flatMap((r) => r.warnings).filter((w) => /not understood/.test(w))).toEqual([]);
    expect(plan.rows.flatMap((r) => r.warnings).filter((w) => /not understood/.test(w))).toHaveLength(5);
  });

  it('never reads an inherited property for a cell like "toString", and skips texts too long to choose for', () => {
    const { db, collectionId } = setup();
    const long = 'x'.repeat(201);
    const rows = [
      ['Model', 'Kind'],
      ['A', 'toString'],
      ['B', 'Shed'],
      ['C', long],
    ];
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'B',
      defaults: { category: 'rolling_stock', status: 'owned' },
      columns: { A: { field: 'productName' }, B: { field: 'category', values: { Shed: 'structure' } } },
    };
    const plan = planImport(db, collectionId, { name: 'S', rows }, mapping);
    expect(plan.rows.map((r) => r.category)).toEqual(['rolling_stock', 'structure', 'rolling_stock']);
    expect(plan.listValues.find((v) => v.raw === 'toString')).toMatchObject({ how: 'unknown' });
    expect(plan.listValues.some((v) => v.raw === long)).toBe(false);
  });

  it('refuses a list value that is not one of the choices', () => {
    const { db, collectionId } = setup();
    const rows = [
      ['Model', 'Kind'],
      ['Shed', 'Shed'],
    ];
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'B',
      defaults: { category: 'rolling_stock', status: 'owned' },
      columns: { A: { field: 'productName' }, B: { field: 'category', values: { Shed: 'shed' } } },
    };
    expect(() => planImport(db, collectionId, { name: 'S', rows }, mapping)).toThrow(CoreError);
  });

  it('reads prices typed with a decimal comma or a currency sign (L2 review C2)', () => {
    const { db, collectionId } = setup();
    const rows = [
      ['Manufacturer', 'Model', 'Cost'],
      ['Atlas', 'GP38-2', '12,50'],
      ['Atlas', 'SD40-2', '€49.95'],
      ['Atlas', 'C44-9W', '1.234,56'],
      ['Atlas', 'GP7', '£35.00'],
    ];
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'C',
      defaults: { category: 'locomotive', status: 'owned' },
      columns: { A: { field: 'manufacturer' }, B: { field: 'productName' }, C: { field: 'cost' } },
    };
    const plan = planImport(db, collectionId, { name: 'S', rows }, mapping);
    expect(plan.rows.map((r) => r.costMinor)).toEqual([1250, 4995, 123456, 3500]);
    expect(plan.rows.flatMap((r) => r.warnings)).toEqual([]);
  });

  it('creates a new list entry once when rows spell it differently (L2 review C5)', () => {
    const { db, ctx, collectionId } = setup();
    const rows = [
      ['Manufacturer', 'Model'],
      ['Micro-Trains', 'Boxcar'],
      ['Micro Trains', 'Hopper'],
      ['MICRO-TRAINS', 'Caboose'],
    ];
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'B',
      defaults: { category: 'rolling_stock', status: 'owned' },
      columns: { A: { field: 'manufacturer' }, B: { field: 'productName' } },
    };
    const { plan } = applyImport(db, ctx, { sheet: { name: 'S', rows }, mapping, sourceKind: 'csv' });
    expect(plan.rows).toHaveLength(3);
    const micro = db
      .select()
      .from(manufacturers)
      .all()
      .filter((m) => /micro/i.test(m.name));
    expect(micro.map((m) => m.name)).toEqual(['Micro-Trains']);
    expect(listItems(db, collectionId)).toHaveLength(3);
  });

  it('clears undone imports from the history and keeps applied ones', () => {
    const { db, ctx, collectionId } = setup();
    const first = applyImport(db, ctx, { sheet: sheet('Locomotives'), mapping: LOCOS, sourceKind: 'xlsx' });
    undoImport(db, ctx, first.batch.id);
    const second = applyImport(db, ctx, { sheet: sheet('Locomotives'), mapping: LOCOS, sourceKind: 'xlsx' });
    expect(listImportBatches(db, collectionId)).toHaveLength(2);
    expect(clearImportHistory(db, ctx)).toEqual({ cleared: 1 });
    expect(listImportBatches(db, collectionId).map((b) => b.id)).toEqual([second.batch.id]);
    expect(clearImportHistory(db, ctx)).toEqual({ cleared: 0 });
    // The applied import can still be undone.
    expect(undoImport(db, ctx, second.batch.id).removed).toBeGreaterThan(0);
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

describe('usDate', () => {
  it('reads US dates, putting two-digit years after this one in the 1900s', () => {
    const now = new Date(2026, 10, 27);
    expect(usDate('3/14/2024', now)).toBe('2024-03-14');
    expect(usDate('3/14/24', now)).toBe('2024-03-14');
    expect(usDate('6/1/97', now)).toBe('1997-06-01');
    expect(usDate('1/2/26', now)).toBe('2026-01-02');
    expect(usDate('2/30/24', now)).toBeNull();
  });
});

describe('dates typed as text, day or month first (L2 review C3)', () => {
  it('reads day/month/year with slashes, dots or dashes, and year-first either way', () => {
    const now = new Date(2026, 10, 27);
    expect(textDate('03/04/2024', 'dmy', now)).toBe('2024-04-03');
    expect(textDate('03/04/2024', 'mdy', now)).toBe('2024-03-04');
    expect(textDate('14.03.2024', 'dmy', now)).toBe('2024-03-14');
    expect(textDate('14-03-24', 'dmy', now)).toBe('2024-03-14');
    expect(textDate('14/03/2024', 'mdy', now)).toBeNull(); // no 14th month
    expect(textDate('2024/03/14', 'dmy', now)).toBe('2024-03-14');
    expect(textDate('2024.3.14', 'mdy', now)).toBe('2024-03-14');
    expect(textDate('14/03.2024', 'dmy', now)).toBeNull(); // mixed separators
  });

  it('uses the collection setting, and the mapping when it says', () => {
    const { db, ctx, collectionId } = setup();
    const rows = [
      ['Manufacturer', 'Model', 'Bought'],
      ['Atlas', 'GP38-2', '03/04/2024'],
    ];
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'C',
      defaults: { category: 'locomotive', status: 'owned' },
      columns: { A: { field: 'manufacturer' }, B: { field: 'productName' }, C: { field: 'acquiredOn' } },
    };
    const read = (m: object) => planImport(db, collectionId, { name: 'S', rows }, m).rows[0]?.acquiredOn;
    // "auto" without a browser to ask (API, MCP): month first, as before.
    expect(read(mapping)).toBe('2024-03-04');
    updateSettings(db, ctx, { 'import.date_order': 'dmy' });
    expect(read(mapping)).toBe('2024-04-03');
    expect(read({ ...mapping, dateOrder: 'mdy' })).toBe('2024-03-04');
  });
});
