import { afterEach, describe, expect, it } from 'vitest';
import {
  addModification,
  convertMinor,
  createItem,
  createOrder,
  createPack,
  findRate,
  itemCost,
  majorToMinor,
  minorDigits,
  roundHalfEven,
  setCostWeights,
  setExchangeRate,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

describe('currency helpers', () => {
  it('knows minor units and rounds half to even', () => {
    expect([minorDigits('USD'), minorDigits('JPY'), minorDigits('KWD')]).toEqual([2, 0, 3]);
    expect([roundHalfEven(2.5), roundHalfEven(3.5), roundHalfEven(2.4), roundHalfEven(2.6)]).toEqual([2, 4, 2, 3]);
    expect(convertMinor(10_000, 'JPY', 'USD', 0.0067)).toBe(6700); // ¥10,000 → $67.00
    expect(convertMinor(1000, 'EUR', 'USD', 1.08)).toBe(1080);
    expect(convertMinor(1234, 'USD', 'USD', 99)).toBe(1234);
  });

  it('finds the latest rate on or before a date, or the inverse pair', () => {
    const { db } = setup();
    setExchangeRate(db, { onDate: '2026-01-01', fromCurrency: 'EUR', toCurrency: 'USD', rate: 1.05 });
    setExchangeRate(db, { onDate: '2026-06-01', fromCurrency: 'EUR', toCurrency: 'USD', rate: 1.1 });
    setExchangeRate(db, { onDate: '2026-06-01', fromCurrency: 'EUR', toCurrency: 'USD', rate: 1.12 });
    expect(findRate(db, 'EUR', 'USD', '2026-03-15')).toBe(1.05);
    expect(findRate(db, 'EUR', 'USD', '2026-11-24')).toBe(1.12);
    expect(findRate(db, 'USD', 'EUR', '2026-11-24')).toBeCloseTo(1 / 1.12);
    expect(findRate(db, 'EUR', 'USD', '2025-12-31')).toBeNull();
  });
});

describe('item cost', () => {
  it('is the purchase line plus its share of shipping and tax, minus discount, plus modifications', () => {
    const { db, ctx, collectionId } = setup();
    const a = createItem(db, ctx, { category: 'rolling_stock' });
    const b = createItem(db, ctx, { category: 'rolling_stock' });
    createOrder(db, ctx, {
      orderedOn: '2026-11-01',
      currency: 'USD',
      shippingMinor: 1000,
      taxMinor: 200,
      discountMinor: 100,
      lines: [
        { kind: 'item', itemId: a.id, unitPriceMinor: 3000 },
        { kind: 'item', itemId: b.id, unitPriceMinor: 1000 },
      ],
    });
    addModification(db, ctx, [a.id], { kind: 'weathering', cost: { amountMinor: 1500, currency: 'USD' } });
    const cost = itemCost(db, collectionId, a.id);
    // Shipping evenly (500); tax (150) and discount (75) by price (§13 2026-12-18).
    expect(cost).toMatchObject({
      currency: 'USD',
      totalMinor: 3000 + 500 + 150 - 75 + 1500,
      estimated: false,
    });
    expect(cost.parts.map((p) => p.source)).toEqual(['purchase', 'modification']);
  });

  it('gives pack children their weighted share of the pack line', () => {
    const { db, ctx, collectionId } = setup();
    const { pack, children } = createPack(db, ctx, {
      name: 'Set',
      category: 'locomotive',
      children: [{ category: 'locomotive' }, { category: 'rolling_stock' }, { category: 'rolling_stock' }],
    });
    setCostWeights(db, ctx, pack.id, [{ itemId: children[0]?.id ?? '', costWeight: 2 }]);
    createOrder(db, ctx, {
      orderedOn: '2026-11-01',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: pack.id, unitPriceMinor: 20_000 }],
    });
    expect(children.map((c) => itemCost(db, collectionId, c.id).totalMinor)).toEqual([10_000, 5000, 5000]);
  });

  it('converts foreign orders with the order rate, else the rate table, else reports a missing rate', () => {
    const { db, ctx, collectionId } = setup();
    const kato = createItem(db, ctx, { category: 'locomotive' });
    const euro = createItem(db, ctx, { category: 'locomotive' });
    createOrder(db, ctx, {
      orderedOn: '2026-11-01',
      currency: 'JPY',
      fxRateToBase: 0.0065,
      lines: [{ kind: 'item', itemId: kato.id, unitPriceMinor: 20_000 }],
    });
    expect(itemCost(db, collectionId, kato.id).totalMinor).toBe(13_000);

    createOrder(db, ctx, {
      orderedOn: '2026-11-01',
      currency: 'EUR',
      lines: [{ kind: 'item', itemId: euro.id, unitPriceMinor: 10_000 }],
    });
    expect(itemCost(db, collectionId, euro.id)).toMatchObject({ totalMinor: null, unknownBecause: ['missing_rate'] });
    setExchangeRate(db, { onDate: '2026-10-31', fromCurrency: 'EUR', toCurrency: 'USD', rate: 1.08 });
    expect(itemCost(db, collectionId, euro.id).totalMinor).toBe(10_800);
  });

  it('is 0 for gifts, the estimate when given, and unknown (null, never 0) otherwise', () => {
    const { db, ctx, collectionId } = setup();
    const gift = createItem(db, ctx, { category: 'structure', costStatus: 'gift' });
    const guess = createItem(db, ctx, {
      category: 'structure',
      costStatus: 'estimated',
      estimatedCost: { amountMinor: 2500, currency: 'USD' },
    });
    const mystery = createItem(db, ctx, { category: 'structure' });
    expect(itemCost(db, collectionId, gift.id).totalMinor).toBe(0);
    expect(itemCost(db, collectionId, guess.id)).toMatchObject({ totalMinor: 2500, estimated: true });
    expect(itemCost(db, collectionId, mystery.id)).toMatchObject({ totalMinor: null, unknownBecause: ['no_purchase'] });
    // A gift can still have modification costs on top.
    addModification(db, ctx, [gift.id], { kind: 'repair', cost: { amountMinor: 700, currency: 'USD' } });
    expect(itemCost(db, collectionId, gift.id).totalMinor).toBe(700);
  });
});

describe('majorToMinor (TS-11)', () => {
  it('turns major units into minor units, half to even, with the currency digits', () => {
    expect(majorToMinor(0.125, 2)).toBe(12);
    expect(majorToMinor(0.135, 2)).toBe(14);
    expect(majorToMinor(45.99, 2)).toBe(4599);
    expect(majorToMinor(1500.5, 0)).toBe(1500);
    expect(majorToMinor(1.2345, 3)).toBe(1234);
  });
});
