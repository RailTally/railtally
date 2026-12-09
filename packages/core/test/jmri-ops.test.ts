import { externalRefs } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyJmriOpsImport,
  createItem,
  createProduct,
  createReference,
  getItem,
  getReference,
  type JmriOpsData,
  type JmriOpsImportEntry,
  listReference,
  planJmriOpsExport,
  planJmriOpsImport,
  prepareJmriOpsExport,
  undoImport,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const car = (over: Partial<JmriOpsImportEntry> & { id: string }): JmriOpsImportEntry => ({
  kind: 'car',
  roadName: 'NATX',
  roadNumber: null,
  type: 'Tank Veg',
  length: 40,
  weightOz: 1.2,
  weightTons: 64,
  built: null,
  color: 'Black',
  owner: null,
  comment: null,
  model: null,
  group: null,
  extra: { moves: '0', load: 'E' },
  ...over,
});

const engine = (over: Partial<JmriOpsImportEntry> & { id: string }): JmriOpsImportEntry => ({
  ...car({ id: over.id }),
  kind: 'engine',
  roadName: 'NS',
  type: 'Diesel',
  length: 59,
  weightOz: null,
  weightTons: 122,
  color: null,
  model: 'GP40',
  ...over,
});

const data = (
  cars: JmriOpsImportEntry[],
  engines: JmriOpsImportEntry[] = [],
  over: Partial<JmriOpsData> = {},
): JmriOpsData => ({ cars, engines, lengthUnit: 'feet', scale: 2, ...over });

function world() {
  const t = setup();
  const n = createReference(t.db, t.ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
  const natx = createReference(t.db, t.ctx, 'road_name', { name: 'NATX', reportingMark: 'NATX', kind: 'leasing' });
  const ns = createReference(t.db, t.ctx, 'road_name', {
    name: 'Norfolk Southern',
    reportingMark: 'NS',
    kind: 'class1',
  });
  const icg = createReference(t.db, t.ctx, 'road_name', {
    name: 'Illinois Central Gulf',
    reportingMark: 'ICG',
    kind: 'class1',
  });
  const tank = createReference(t.db, t.ctx, 'car_type', { name: 'Tank car', aliases: ['Tank Veg', 'Tank Oil'] });
  const hopper = createReference(t.db, t.ctx, 'car_type', { name: 'Hopper', aliases: ['HopCoal'] });
  const gp40 = createReference(t.db, t.ctx, 'prototype_model', { name: 'EMD GP40', aliases: ['GP40'] });
  const carKit = createProduct(t.db, t.ctx, { category: 'rolling_stock', name: 'Car kit', scaleId: n.id }).product;
  const locoModel = createProduct(t.db, t.ctx, { category: 'locomotive', name: 'GP40 model', scaleId: n.id }).product;
  const rolling = (road: string, number: string, equipment: Record<string, unknown> = {}) =>
    createItem(t.db, t.ctx, {
      productId: carKit.id,
      status: 'owned',
      currentRoadNameId: road,
      currentRoadNumber: number,
      ...(Object.keys(equipment).length ? { equipment } : {}),
    });
  const loco = (number: string) =>
    createItem(t.db, t.ctx, {
      productId: locoModel.id,
      status: 'owned',
      currentRoadNameId: ns.id,
      currentRoadNumber: number,
    });
  const links = () => t.db.select().from(externalRefs).where(eq(externalRefs.collectionId, t.collectionId)).all();
  return { ...t, n, natx, ns, icg, tank, hopper, gp40, rolling, loco, links };
}

describe('OperationsPro import', () => {
  it('fills only empty fields on matched cars and leaves new ones out unless picked', () => {
    const { db, collectionId, n, natx, rolling, tank, links } = world();
    const blank = rolling(natx.id, '250924');
    rolling(natx.id, '250932', { carTypeId: tank.id, weightG: 51, lengthScaleFt: 41, color: 'Green' });
    const plan = planJmriOpsImport(
      db,
      collectionId,
      data([
        car({ id: 'NATX250924', roadNumber: '250924', built: '6-77' }),
        car({ id: 'NATX250932', roadNumber: '250932', built: '1979' }),
        car({ id: 'AESX04533', roadName: 'AESX', roadNumber: '04533', type: 'FlatBHPaper' }),
      ]),
    );
    expect(plan.counts).toMatchObject({ cars: 3, update: 2, create: 0, skip: 1, new: 1 });
    expect(plan.needsScale).toBe(false);
    expect(plan.suggestedScaleId).toBe(n.id); // Operations.xml scale 2 = N
    const [a, b, c] = plan.rows;
    expect(a).toMatchObject({ key: 'car:NATX250924', action: 'update', item: { id: blank.id } });
    expect(a?.changes.map((x) => [x.field, x.after])).toEqual([
      ['carType', 'Tank car'],
      ['length', '40 scale ft'],
      ['weight', '1.2 oz'],
      ['built', '6-77'],
      ['color', 'Black'],
    ]);
    // Only the empty built date fills in; the measured weight, length, type and colour stay.
    expect(b?.changes.map((x) => x.field)).toEqual(['built']);
    expect(c).toMatchObject({ action: 'skip', match: { kind: 'new' } });
    expect(links()).toHaveLength(0);
  });

  it('applies, links, and undoes back to empty', () => {
    const { db, collectionId, ctx, natx, rolling, tank, links } = world();
    const blank = rolling(natx.id, '250924');
    const filled = rolling(natx.id, '250932', { weightG: 51 });
    const ops = data([
      car({ id: 'NATX250924', roadNumber: '250924', built: '6-77', extra: { locationId: '12', load: 'L' } }),
      car({ id: 'NATX250932', roadNumber: '250932' }),
    ]);
    const { batch } = applyJmriOpsImport(db, ctx, ops, { sourceFilename: 'operations.zip' });
    expect(batch.sourceKind).toBe('jmri_ops');
    const after = getItem(db, collectionId, blank.id).equipment;
    expect(after).toMatchObject({ carTypeId: tank.id, lengthScaleFt: 40, builtLabel: '6-77', color: 'Black' });
    expect(after?.weightG).toBeCloseTo(34, 0);
    expect(getItem(db, collectionId, filled.id).equipment?.weightG).toBe(51);
    const l = links();
    expect(l.map((x) => [x.system, x.externalId])).toEqual([
      ['jmri_ops_car', 'NATX250924'],
      ['jmri_ops_car', 'NATX250932'],
    ]);
    // Operating data is kept on the link, not on the item.
    const extra = l[0]?.extra as { jmri: Record<string, string> } | undefined;
    expect(extra?.jmri).toEqual({ locationId: '12', load: 'L' });

    // Next time they're linked.
    const again = planJmriOpsImport(db, collectionId, ops);
    expect(again.rows.map((r) => r.match.kind)).toEqual(['linked', 'linked']);
    expect(again.counts.changes).toBe(0);

    undoImport(db, ctx, batch.id);
    expect(getItem(db, collectionId, blank.id).equipment).toMatchObject({
      carTypeId: null,
      lengthScaleFt: null,
      weightG: null,
      builtLabel: null,
      color: null,
    });
    expect(getItem(db, collectionId, filled.id).deletedAt).toBeNull();
    expect(links()).toHaveLength(0);
  });

  it('asks when the road differs or several items share road and number', () => {
    const { db, collectionId, ctx, icg, ns, rolling } = world();
    const icgCar = rolling(icg.id, '910300');
    const hoppers = [rolling(ns.id, '76430'), rolling(ns.id, '76430'), rolling(ns.id, '76430')];
    const ops = data([
      car({ id: 'IC910300', roadName: 'IC', roadNumber: '910300', type: 'HopGrain' }),
      car({ id: 'NS76430', roadName: 'NS', roadNumber: '76430', type: 'HopCoal' }),
    ]);
    const plan = planJmriOpsImport(db, collectionId, ops);
    expect(plan.rows.map((r) => [r.match.kind, r.action])).toEqual([
      ['ambiguous', 'skip'],
      ['ambiguous', 'skip'],
    ]);
    expect(plan.rows[0]?.match).toMatchObject({ reason: 'road_differs', candidates: [icgCar.id] });
    expect(plan.rows[1]?.match).toMatchObject({ reason: 'several_items' });
    expect(plan.rows[1]?.candidates).toHaveLength(3);

    // Picking one of the hoppers updates just that one.
    const picked = hoppers[1]?.id as string;
    applyJmriOpsImport(db, ctx, ops, { choices: { 'car:NS76430': { itemId: picked } } });
    expect(getItem(db, collectionId, picked).equipment?.lengthScaleFt).toBe(40);
    expect(getItem(db, collectionId, hoppers[0]?.id as string).equipment?.lengthScaleFt ?? null).toBeNull();
    expect(getItem(db, collectionId, icgCar.id).equipment?.lengthScaleFt ?? null).toBeNull();
  });

  it('adds a picked new car with new list entries, and undo removes them', () => {
    const { db, collectionId, ctx, n } = world();
    const ops = data([
      car({ id: 'AESX04533', roadName: 'AESX', roadNumber: '04533', type: 'FlatBHPaper', comment: 'Bent stake' }),
    ]);
    expect(() => applyJmriOpsImport(db, ctx, ops)).toThrow(/Nothing to import/);
    const plan = planJmriOpsImport(db, collectionId, ops, { choices: { 'car:AESX04533': 'new' } });
    expect(plan.needsScale).toBe(true);
    expect(plan.rows[0]?.creates).toEqual({
      name: 'FlatBHPaper',
      roadName: { name: 'AESX', isNew: true },
      carType: { name: 'FlatBHPaper', isNew: true },
    });
    expect(() => applyJmriOpsImport(db, ctx, ops, { choices: { 'car:AESX04533': 'new' } })).toThrow(/scale/);
    const { batch } = applyJmriOpsImport(db, ctx, ops, { choices: { 'car:AESX04533': 'new' }, scaleId: n.id });
    const roads = listReference(db, collectionId, 'road_name').filter((r) => r.name === 'AESX');
    expect(roads[0]).toMatchObject({ reportingMark: 'AESX', kind: 'private_owner' });
    const types = listReference(db, collectionId, 'car_type').filter((r) => r.name === 'FlatBHPaper');
    expect((types[0] as { attributes?: Record<string, string> }).attributes).toEqual({ jmri_type: 'FlatBHPaper' });

    const again = planJmriOpsImport(db, collectionId, ops);
    const itemId = again.rows[0]?.item?.id as string;
    const item = getItem(db, collectionId, itemId);
    expect(item).toMatchObject({ status: 'owned', currentRoadNumber: '04533', notes: 'Bent stake' });
    expect(item.equipment).toMatchObject({ lengthScaleFt: 40, color: 'Black', carTypeId: types[0]?.id });

    undoImport(db, ctx, batch.id);
    expect(getItem(db, collectionId, itemId).deletedAt).not.toBeNull();
    expect(listReference(db, collectionId, 'road_name').some((r) => r.name === 'AESX')).toBe(false);
    expect(listReference(db, collectionId, 'car_type').some((r) => r.name === 'FlatBHPaper')).toBe(false);
  });

  it('an import sent again adds the car once (Codex adversarial review 2026-12-09, batch 5)', () => {
    const { db, collectionId, ctx, n } = world();
    const ops = data([car({ id: 'AESX04533', roadName: 'AESX', roadNumber: '04533', type: 'FlatBHPaper' })]);
    const opts = { choices: { 'car:AESX04533': 'new' as const }, scaleId: n.id };
    const request = { id: '0190a0b0-0000-7000-8000-0000000000c1', fingerprint: 'f' };
    const first = applyJmriOpsImport(db, ctx, ops, { ...opts, request });
    const again = applyJmriOpsImport(db, ctx, ops, { ...opts, request });
    expect(again.batch.id).toBe(first.batch.id);
    // It reports what the first one did (Codex adversarial review of 3d6ade1).
    expect(again.plan.counts).toMatchObject({ create: 1 });
    expect(again.plan.counts).toEqual(first.plan.counts);
    const owned = () =>
      db.$client
        .prepare("select count(*) as n from items where deleted_at is null and current_road_number = '04533'")
        .get() as {
        n: number;
      };
    expect(owned().n).toBe(1);
    // A new request still holding the old "add as new" choice: refused, the car is linked now.
    expect(() =>
      applyJmriOpsImport(db, ctx, ops, { ...opts, request: { ...request, id: crypto.randomUUID() } }),
    ).toThrow(/already linked/);
    expect(owned().n).toBe(1);
    expect(planJmriOpsImport(db, collectionId, ops).rows[0]?.match.kind).toBe('linked');
  });

  it('matches engines to locomotives and fills the model and length', () => {
    const { db, collectionId, ctx, gp40, loco, natx, rolling } = world();
    const a = loco('3052');
    rolling(natx.id, '3052'); // a car with the same number is never an engine match
    const ops = data(
      [],
      [engine({ id: 'NS3052', roadNumber: '3052' }), engine({ id: 'OTTX5072', roadName: 'OTTX', roadNumber: '5072' })],
    );
    const plan = planJmriOpsImport(db, collectionId, ops);
    expect(plan.rows.map((r) => [r.key, r.match.kind])).toEqual([
      ['engine:NS3052', 'matched'],
      ['engine:OTTX5072', 'new'],
    ]);
    expect(plan.rows[0]?.changes.map((c) => [c.field, c.after])).toEqual([
      ['model', 'EMD GP40'],
      ['length', '59 scale ft'],
    ]);
    applyJmriOpsImport(db, ctx, ops);
    expect(getItem(db, collectionId, a.id).equipment).toMatchObject({ prototypeModelId: gp40.id, lengthScaleFt: 59 });
    expect(getReference(db, collectionId, 'prototype_model', gp40.id).name).toBe('EMD GP40');
  });

  it('converts metres and leaves weights out when JMRI is metric', () => {
    const { db, collectionId, natx, rolling } = world();
    rolling(natx.id, '250924');
    const plan = planJmriOpsImport(
      db,
      collectionId,
      data([car({ id: 'NATX250924', roadNumber: '250924', length: 12.2 })], [], { lengthUnit: 'meters' }),
    );
    const row = plan.rows[0];
    expect(row?.changes.find((c) => c.field === 'length')?.after).toBe('40 scale ft');
    expect(row?.changes.some((c) => c.field === 'weight')).toBe(false);
    expect(row?.warnings[0]).toMatch(/metres/);
  });
});

describe('OperationsPro export', () => {
  it('writes what RailTally knows where JMRI says something else', () => {
    const { db, collectionId, natx, ns, hopper, rolling, tank } = world();
    rolling(natx.id, '250924', { carTypeId: tank.id, weightG: 51, lengthScaleFt: 40, color: 'Black' });
    rolling(natx.id, '250932'); // nothing known: JMRI keeps its values
    const renumbered = rolling(ns.id, '76431', { carTypeId: hopper.id, builtLabel: '6-77' });
    // Linked by an earlier import, then renumbered in RailTally (a modification).
    db.insert(externalRefs)
      .values({
        collectionId,
        system: 'jmri_ops_car',
        profile: '',
        targetType: 'item',
        targetId: renumbered.id,
        externalId: 'NS76430',
        extra: {},
      })
      .run();
    const ops = data([
      car({ id: 'NATX250924', roadNumber: '250924', type: 'Tank Oil', weightOz: 3.2 }),
      car({ id: 'NATX250932', roadNumber: '250932' }),
      car({ id: 'NS76430', roadName: 'NS', roadNumber: '76430', type: 'HopCoal', built: null }),
    ]);
    const plan = planJmriOpsExport(db, collectionId, ops);
    expect(plan.unchanged).toBe(1);
    expect(plan.updates.map((u) => [u.entryId, u.attrs])).toEqual([
      // Tank Oil is the same car type as Tank Veg's "Tank car", so the type stays; the weight changes.
      ['NATX250924', { weight: '1.8' }],
      ['NS76430', { roadNumber: '76431', built: '6-77' }],
    ]);
    expect(plan.newCars).toEqual([]);
    expect(plan.newEngines).toEqual([]);
  });

  it('offers owned cars JMRI lacks, with reasons when JMRI needs more', () => {
    const { db, collectionId, natx, ns, rolling, tank } = world();
    const ready = rolling(natx.id, '250999', { carTypeId: tank.id, lengthScaleFt: 39.6, weightG: 40 });
    const noLength = rolling(natx.id, '250998', { carTypeId: tank.id });
    const twin = rolling(ns.id, '76430', { carTypeId: tank.id, lengthScaleFt: 40 });
    const twin2 = rolling(ns.id, '76430', { carTypeId: tank.id, lengthScaleFt: 40 });
    const ops = data([car({ id: 'NATX250924', roadNumber: '250924' })]);
    const plan = planJmriOpsExport(db, collectionId, ops);
    const by = new Map(plan.newCars.map((n) => [n.itemId, n]));
    expect(by.get(ready.id)?.jmri).toEqual({
      id: 'NATX250999',
      roadName: 'NATX',
      roadNumber: '250999',
      what: 'Tank car',
      length: '40',
    });
    expect(by.get(noLength.id)?.reason).toBe('Needs a length');
    // Two of yours share road and number: JMRI can hold only one.
    expect([by.get(twin.id)?.reason ?? null, by.get(twin2.id)?.reason ?? null].sort()).toEqual([
      'JMRI already has a car with this road name and number',
      null,
    ]);

    const out = prepareJmriOpsExport(db, collectionId, ops, { include: [ready.id] });
    expect(out.newCars).toEqual([
      {
        id: 'NATX250999',
        roadName: 'NATX',
        roadNumber: '250999',
        type: 'Tank car',
        length: '40',
        color: null,
        weightOz: '1.4',
        built: null,
      },
    ]);
    expect(() => prepareJmriOpsExport(db, collectionId, ops, { include: [noLength.id] })).toThrow(/can't be added/);
    expect(() => prepareJmriOpsExport(db, collectionId, ops, { include: [] })).toThrow(/Nothing to send/);
  });

  it('offers owned locos as new engines, steam or diesel by wheel arrangement', () => {
    const t = setup();
    const n = createReference(t.db, t.ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
    const up = createReference(t.db, t.ctx, 'road_name', {
      name: 'Union Pacific',
      reportingMark: 'UP',
      kind: 'class1',
    });
    const fef = createReference(t.db, t.ctx, 'prototype_model', {
      name: 'ALCO FEF-3',
      aliases: ['FEF-3'],
      attributes: { wheel_arrangement: '4-8-4' },
    });
    const sd40 = createReference(t.db, t.ctx, 'prototype_model', { name: 'EMD SD40-2', aliases: ['SD40-2'] });
    const product = (name: string, model: string) =>
      createProduct(t.db, t.ctx, { category: 'locomotive', name, scaleId: n.id, prototypeModelId: model }).product;
    const steam = createItem(t.db, t.ctx, {
      productId: product('Big steam', fef.id).id,
      status: 'owned',
      currentRoadNameId: up.id,
      currentRoadNumber: '844',
      equipment: { lengthScaleFt: 115 },
    });
    const diesel = createItem(t.db, t.ctx, {
      productId: product('Road diesel', sd40.id).id,
      status: 'owned',
      currentRoadNameId: up.id,
      currentRoadNumber: '3000',
    });
    const plan = planJmriOpsExport(t.db, t.collectionId, data([], []));
    const by = new Map(plan.newEngines.map((e) => [e.itemId, e]));
    expect(by.get(steam.id)?.jmri).toEqual({
      id: 'UP844',
      roadName: 'UP',
      roadNumber: '844',
      what: 'FEF-3 (Steam)',
      length: '115',
    });
    expect(by.get(diesel.id)?.reason).toBe('Needs a length');
    const out = prepareJmriOpsExport(t.db, t.collectionId, data([], []), { include: [steam.id] });
    expect(out.newEngines).toEqual([
      { id: 'UP844', roadName: 'UP', roadNumber: '844', model: 'FEF-3', type: 'Steam', length: '115', built: null },
    ]);
  });

  it('uses JMRI type names, falling back to the parent car type', () => {
    const { db, collectionId, ctx, natx, rolling } = world();
    const boxcar = createReference(db, ctx, 'car_type', { name: 'Boxcar', attributes: { jmri_type: 'Boxcar' } });
    const fifty = createReference(db, ctx, 'car_type', { name: "50' boxcar", parentId: boxcar.id });
    const sub = rolling(natx.id, '1', { carTypeId: fifty.id, lengthScaleFt: 50 });
    rolling(natx.id, '2', { carTypeId: fifty.id, lengthScaleFt: 50 });
    const plan = planJmriOpsExport(
      db,
      collectionId,
      data([car({ id: 'NATX2', roadNumber: '2', type: 'Boxcar', length: 50 })]),
    );
    // JMRI's "Boxcar" already means the 50' boxcar's parent: nothing to change.
    expect(plan.updates).toEqual([]);
    expect(plan.newCars.find((n) => n.itemId === sub.id)?.jmri?.what).toBe('Boxcar');
  });
});
