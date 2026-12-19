import { afterEach, describe, expect, it } from 'vitest';
import {
  addPayment,
  addValuation,
  changeItemStatus,
  createItem,
  createOrder,
  createPack,
  createProduct,
  createReference,
  dashboard,
  deleteItem,
  duplicateRoadNumbers,
  getItem,
  getOrder,
  itemCounts,
  recommendedWeightOz,
  setItemPrice,
  underweightCars,
  wheelsetPlanner,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function world() {
  const t = setup();
  const ho = createReference(t.db, t.ctx, 'scale', { name: 'HO', ratio: 87, gaugeMm: 16.5 });
  const n = createReference(t.db, t.ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
  const ns = createReference(t.db, t.ctx, 'road_name', {
    name: 'Norfolk Southern',
    reportingMark: 'NS',
    kind: 'class1',
  });
  const plastic = createReference(t.db, t.ctx, 'wheel_type', { name: 'Plastic' });
  const metal = createReference(t.db, t.ctx, 'wheel_type', { name: 'Metal' });
  const a553 = createReference(t.db, t.ctx, 'axle_length', { name: '0.553 in' });
  const car = (scaleId: string, equipment: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const { product } = createProduct(t.db, t.ctx, { category: 'rolling_stock', name: 'Car', scaleId });
    return createItem(t.db, t.ctx, { productId: product.id, status: 'owned', equipment, ...extra });
  };
  return { ...t, ho, n, ns, plastic, metal, a553, car };
}

describe('reports', () => {
  it('RP-20.1 recommended weights for every scale in its table, nothing for others', () => {
    const std = (ratio: number) => ({ ratio, trackGaugeKind: 'standard' });
    const narrow = (ratio: number) => ({ ratio, trackGaugeKind: 'narrow' });
    expect(recommendedWeightOz(std(87), 6)).toBe(4); // HO: 1 + 0.5 * 6
    expect(recommendedWeightOz(std(160), 4)).toBeCloseTo(1.1); // N: 0.5 + 0.15 * 4
    expect(recommendedWeightOz(std(150), 4)).toBeCloseTo(1.1); // Japanese N
    expect(recommendedWeightOz(std(64), 8)).toBe(6); // S: 2 + 0.5 * 8
    expect(recommendedWeightOz(std(48), 10)).toBe(15); // O: 5 + 1 * 10
    expect(recommendedWeightOz(std(120), 4)).toBe(2.25); // TT: 0.75 + 0.375 * 4
    expect(recommendedWeightOz(narrow(87), 4)).toBe(2.25); // HOn3: 0.75 + 0.375 * 4
    expect(recommendedWeightOz(narrow(64), 6)).toBe(4); // Sn3: 1 + 0.5 * 6
    expect(recommendedWeightOz(narrow(48), 6)).toBe(6); // On3 (and On30): 1.5 + 0.75 * 6
    expect(recommendedWeightOz({ ratio: 87 }, 6)).toBe(4); // gauge unknown: standard
    expect(recommendedWeightOz(std(220), 4)).toBeNull(); // Z
    expect(recommendedWeightOz(std(76), 4)).toBeNull(); // OO
    expect(recommendedWeightOz(narrow(160), 4)).toBeNull(); // Nn3
    expect(recommendedWeightOz(std(22), 4)).toBeNull(); // G
  });

  it('flags cars lighter than RP-20.1 and counts the rest', () => {
    const { db, collectionId, ho, n, car } = world();
    // HO 50 ft car = 6.9 in -> 4.45 oz recommended; 100 g = 3.53 oz.
    const light = car(ho.id, { lengthScaleFt: 50, weightG: 100 });
    car(ho.id, { lengthScaleFt: 50, weightG: 140 }); // 4.94 oz: fine
    car(n.id, { lengthScaleFt: 50 }); // no weight
    const z = createReference(db, { collectionId, actor: { kind: 'system' } } as never, 'scale', {
      name: 'Z',
      ratio: 220,
      gaugeMm: 6.5,
    });
    car(z.id, { lengthScaleFt: 50, weightG: 100 });
    const r = underweightCars(db, collectionId);
    expect(r.underweight.map((x) => x.itemId)).toEqual([light.id]);
    expect(r.underweight[0]).toMatchObject({ scale: 'HO', recommendedOz: 4.45, weightOz: 3.53, shortOz: 0.92 });
    // Metric figures come from the exact values: 100 g stays 100 g.
    expect(r.underweight[0]).toMatchObject({ lengthMm: 175, weightG: 100, recommendedG: 126.1, shortG: 26.1 });
    expect(r).toMatchObject({ ok: 1, notWeighed: 1, otherScale: 1 });
  });

  it('plans wheelsets for plastic-wheeled cars by diameter and axle length', () => {
    const { db, collectionId, ho, plastic, metal, a553, car } = world();
    car(ho.id, { wheelTypeId: plastic.id, wheelDiameterIn: 33, axleLengthId: a553.id, axleCount: 4 });
    car(ho.id, { wheelTypeId: plastic.id, wheelDiameterIn: 33, axleLengthId: a553.id });
    car(ho.id, { wheelTypeId: plastic.id, wheelDiameterIn: 36, axleLengthId: a553.id, axleCount: 6 });
    car(ho.id, { wheelTypeId: metal.id, wheelDiameterIn: 33, axleLengthId: a553.id });
    car(ho.id, {});
    const r = wheelsetPlanner(db, collectionId);
    expect(r.groups.map((g) => [g.wheelDiameterIn, g.axleLength, g.cars, g.wheelsets, g.assumedAxles])).toEqual([
      [33, '0.553 in', 2, 8, 1],
      [36, '0.553 in', 1, 6, 0],
    ]);
    expect(r.unknownWheels).toBe(1);
  });

  it('finds cars lettered the same with the same number, including a lettered mark', () => {
    const { db, ctx, collectionId, ho, ns, car } = world();
    const a = car(ho.id, {}, { deliveredRoadNameId: ns.id, deliveredRoadNumber: '76430' });
    const b = car(ho.id, {}, { deliveredRoadNameId: ns.id, deliveredRoadNumber: '76430' });
    car(ho.id, {}, { deliveredRoadNameId: ns.id, deliveredRoadNumber: '1' });
    const gatx = createReference(db, ctx, 'road_name', { name: 'GATX', reportingMark: 'GATX', kind: 'leasing' });
    const dow = createReference(db, ctx, 'road_name', {
      name: 'Dow Chemical',
      reportingMark: 'DOWX',
      kind: 'private_owner',
    });
    const c = car(ho.id, {}, { deliveredRoadNameId: gatx.id, deliveredRoadNumber: '9' });
    const d = car(ho.id, {}, { deliveredRoadNameId: dow.id, deliveredRoadNumber: '9', deliveredReportingMark: 'GATX' });
    const groups = duplicateRoadNumbers(db, collectionId);
    const ids = groups.map((g) => g.items.map((i) => i.itemId).sort());
    expect(ids).toContainEqual([a.id, b.id].sort());
    expect(ids).toContainEqual([c.id, d.id].sort());
    expect(groups).toHaveLength(2);
  });
});

describe('dashboard', () => {
  it('values by category, lists preorders soonest first with what is owed, and shows recent activity', () => {
    const { db, ctx, collectionId, ho, car } = world();
    const owned = car(ho.id, {});
    setItemPrice(db, ctx, owned.id, { amountMinor: 3000, currency: 'USD' });
    const valued = car(ho.id, {});
    setItemPrice(db, ctx, valued.id, { amountMinor: 2000, currency: 'USD' });
    addValuation(db, ctx, valued.id, { kind: 'replacement', amountMinor: 4500, asOfOn: '2026-11-01', source: 'msrp' });

    const late = createItem(db, ctx, {
      category: 'locomotive',
      name: 'SD70ACe',
      status: 'preordered',
      eta: { on: '2027-06-01', precision: 'month' },
    });
    const soon = createItem(db, ctx, {
      category: 'locomotive',
      name: 'GP38-2',
      status: 'preordered',
      eta: { on: '2027-01-01', precision: 'month' },
    });
    createOrder(db, ctx, {
      orderedOn: '2026-10-01',
      currency: 'USD',
      status: 'open',
      totalMinor: 40000,
      lines: [
        { kind: 'item', itemId: late.id, unitPriceMinor: 20000 },
        { kind: 'item', itemId: soon.id, unitPriceMinor: 20000 },
      ],
    });
    changeItemStatus(db, ctx, owned.id, { to: 'sold', version: getItem(db, collectionId, owned.id).version });

    const d = dashboard(db, collectionId);
    expect(d.value.rows).toEqual([
      expect.objectContaining({
        category: 'rolling_stock',
        items: 1,
        costMinor: 2000,
        valueMinor: 4500,
        valued: 1,
        atCost: 0,
      }),
    ]);
    expect(d.preorders).toMatchObject({ count: 2, owedMinor: 40000 });
    expect(d.preorders.next.map((p) => p.itemId)).toEqual([soon.id, late.id]);
    expect(d.activity[0]).toMatchObject({ itemId: owned.id, fromStatus: 'owned', toStatus: 'sold' });
    expect(d.activity.length).toBeGreaterThanOrEqual(4);
  });

  it("counts only the still-preordered lines' balance, not what is unpaid on a car already received (2026-12-19)", () => {
    const { db, ctx, collectionId } = setup();
    const here = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    const waiting = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const order = createOrder(db, ctx, {
      orderedOn: '2026-10-01',
      currency: 'USD',
      status: 'open',
      totalMinor: 40000,
      lines: [
        { kind: 'item', itemId: here.id, unitPriceMinor: 10000 },
        { kind: 'item', itemId: waiting.id, unitPriceMinor: 30000 },
      ],
    });
    addPayment(db, ctx, order.id, { kind: 'deposit', amountMinor: 4000, currency: 'USD', paidOn: '2026-10-02' });
    changeItemStatus(db, ctx, here.id, { to: 'owned', version: getItem(db, collectionId, here.id).version });
    // The $400 order has $40 paid. The deposit is shared over the lines by cost: the loco still
    // owes 30000 − 3000. The car's unpaid 9000 is the collection's (counted at cost in its value).
    expect(dashboard(db, collectionId).preorders).toMatchObject({ count: 1, owedMinor: 27000 });
  });

  it("never reports more owed than the order's own balance, or owed on a trashed preorder", () => {
    const { db, ctx, collectionId } = setup();
    const here = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    const waiting = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const order = createOrder(db, ctx, {
      orderedOn: '2026-10-01',
      currency: 'USD',
      status: 'open',
      totalMinor: 40000,
      lines: [
        { kind: 'item', itemId: here.id, unitPriceMinor: 10000 },
        { kind: 'item', itemId: waiting.id, unitPriceMinor: 30000 },
      ],
    });
    const carLine = getOrder(db, collectionId, order.id).lines.find((l) => l.itemId === here.id);
    // A $150 payment tied to the received car: only $100 of it can pay for the car.
    addPayment(db, ctx, order.id, {
      kind: 'deposit',
      amountMinor: 15000,
      currency: 'USD',
      paidOn: '2026-10-02',
      orderLineId: carLine?.id,
    });
    changeItemStatus(db, ctx, here.id, { to: 'owned', version: getItem(db, collectionId, here.id).version });
    expect(dashboard(db, collectionId).preorders.owedMinor).toBe(25000);
  });

  it('leaves out what a preorder in the trash would owe', () => {
    const { db, ctx, collectionId } = setup();
    const keep = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const gone = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    createOrder(db, ctx, {
      orderedOn: '2026-10-01',
      currency: 'USD',
      status: 'open',
      totalMinor: 20000,
      lines: [
        { kind: 'item', itemId: keep.id, unitPriceMinor: 10000 },
        { kind: 'item', itemId: gone.id, unitPriceMinor: 10000 },
      ],
    });
    expect(dashboard(db, collectionId).preorders.owedMinor).toBe(20000);
    deleteItem(db, ctx, gone.id);
    expect(dashboard(db, collectionId).preorders.owedMinor).toBe(10000);
  });

  it('converts what is owed on foreign preorders, never adding yen to dollars (L2 review B2)', () => {
    const { db, ctx, collectionId } = world();
    const preorder = (name: string, currency: string, totalMinor: number, fxRateToBase?: number) => {
      const it = createItem(db, ctx, { category: 'locomotive', name, status: 'preordered' });
      createOrder(db, ctx, {
        orderedOn: '2026-10-01',
        currency,
        status: 'open',
        totalMinor,
        ...(fxRateToBase ? { fxRateToBase } : {}),
        lines: [{ kind: 'item', itemId: it.id, unitPriceMinor: totalMinor }],
      });
      return it;
    };
    preorder('Dollar loco', 'USD', 5000);
    preorder('Yen loco', 'JPY', 15000, 0.0067); // ¥15,000 at 0.0067 USD per yen = $100.50
    preorder('Pound loco', 'GBP', 2000); // no rate anywhere
    const d = dashboard(db, collectionId);
    expect(d.preorders).toMatchObject({ count: 3, owedMinor: 5000 + 10050, owedUnconverted: 1 });
    const yen = d.preorders.next.find((p) => p.name === 'Yen loco');
    expect(yen).toMatchObject({ orderBalanceDueMinor: 15000, orderCurrency: 'JPY' });
  });
});

describe('itemCounts', () => {
  it('counts live items by status and category, leaving out the trash', () => {
    const { db, ctx, collectionId, ho, car } = world();
    car(ho.id, {});
    car(ho.id, {}, { status: 'wishlist' });
    const gone = car(ho.id, {});
    createItem(db, ctx, { category: 'locomotive', name: 'GP38-2', status: 'preordered' });
    deleteItem(db, ctx, gone.id);
    expect(itemCounts(db, collectionId)).toEqual({
      total: 3,
      byStatus: { owned: 1, wishlist: 1, preordered: 1 },
      byCategory: { rolling_stock: 2, locomotive: 1 },
      ownedByCategory: { rolling_stock: 1 },
    });
  });

  it('counts a set once: not the set itself, and not twice in preorders', () => {
    const { db, ctx, collectionId } = world();
    createPack(db, ctx, {
      category: 'locomotive',
      name: 'Starter set',
      status: 'preordered',
      children: [
        { category: 'locomotive', name: 'GP38-2' },
        { category: 'rolling_stock', name: 'Boxcar', quantity: 2 },
      ],
    });
    const d = dashboard(db, collectionId);
    expect(d.preorders.count).toBe(1);
    expect(d.preorders.next.map((p) => p.name)).toEqual(['Starter set']);
    expect(itemCounts(db, collectionId)).toMatchObject({ total: 3, byStatus: { preordered: 3 } });
  });
});
