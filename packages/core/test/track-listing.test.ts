// Counted track is only what the piece is (data-model §13 2026-12-11 "Counted track").
import { afterEach, describe, expect, it } from 'vitest';
import { CoreError, changeItemStatus, createItem, createProduct, updateItem } from '../src/index.ts';
import { cleanItemRow } from '../src/transfer/clean.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function fieldsOf(fn: () => unknown): string[] | string | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (!(e instanceof CoreError)) return `not a CoreError: ${String(e)}`;
    const fields = (e.details as { fields?: Record<string, unknown> } | undefined)?.fields;
    return fields ? Object.keys(fields).sort() : e.code;
  }
}

function world() {
  const s = setup();
  const product = createProduct(s.db, s.ctx, {
    category: 'track',
    name: 'Unitrack 248mm straight',
    catalogNumber: '20-000',
    piecesPerPack: 4,
  }).product;
  return { ...s, product };
}

const USD = (amountMinor: number) => ({ amountMinor, currency: 'USD' });

describe('counted track holds only what the piece is', () => {
  it('refuses a price, date, condition or place when created', () => {
    const { db, ctx, product } = world();
    expect(
      fieldsOf(() =>
        createItem(db, ctx, {
          productId: product.id,
          trackingMode: 'lot',
          pricePaid: USD(1000),
          acquired: { on: '2026-12-01', precision: 'day' },
          conditionGrade: 9,
          forSale: true,
        }),
      ),
    ).toEqual(['acquired', 'conditionGrade', 'forSale', 'pricePaid']);
  });

  it('takes the fields a listing has, and nulls', () => {
    const { db, ctx, product } = world();
    const lot = createItem(db, ctx, {
      productId: product.id,
      trackingMode: 'lot',
      name: 'Yard straights',
      notes: 'For the yard ladder',
      locationId: null,
      pricePaid: null,
    });
    expect(lot.trackingMode).toBe('lot');
    expect(lot.notes).toBe('For the yard ladder');
  });

  it('refuses them on an edit too', () => {
    const { db, ctx, product } = world();
    const lot = createItem(db, ctx, { productId: product.id, trackingMode: 'lot' });
    expect(fieldsOf(() => updateItem(db, ctx, lot.id, { version: lot.version, serialNumber: 'A1' }))).toEqual([
      'serialNumber',
    ]);
    const edited = updateItem(db, ctx, lot.id, { version: lot.version, notes: 'ok', conditionGrade: null });
    expect(edited.notes).toBe('ok');
  });

  it('is never preordered: its orders bring the pieces', () => {
    const { db, ctx, product } = world();
    expect(
      fieldsOf(() => createItem(db, ctx, { productId: product.id, trackingMode: 'lot', status: 'preordered' })),
    ).toEqual(['status']);
    const lot = createItem(db, ctx, { productId: product.id, trackingMode: 'lot', status: 'wishlist' });
    expect(fieldsOf(() => changeItemStatus(db, ctx, lot.id, { to: 'preordered', version: lot.version }))).toEqual([
      'to',
    ]);
  });

  it('leaves one-by-one track alone', () => {
    const { db, ctx } = world();
    const turnout = createItem(db, ctx, {
      category: 'track',
      name: '#6 turnout',
      pricePaid: USD(1720),
      conditionGrade: 10,
    });
    expect(turnout.trackingMode).toBe('unit');
    expect(turnout.conditionGrade).toBe(10);
  });

  it('a transfer file from before cleans counted track like migration 0031 (Codex review of e57469c)', () => {
    const row = (over: Record<string, unknown>) =>
      cleanItemRow(
        {
          category: 'track',
          status: 'owned',
          trackingMode: 'lot',
          conditionGrade: 8,
          locationId: '01900000-0000-7000-8000-000000000001',
          acquiredOn: '2025-03-04',
          acquiredPrecision: 'day',
          forSale: true,
          ...over,
        },
        1,
      ).columns;
    const priced = row({ pricePaidMinor: 1500, pricePaidCurrency: 'JPY' });
    expect(priced).toMatchObject({
      conditionGrade: null,
      locationId: null,
      forSale: false,
      pricePaidMinor: 1500,
      acquiredOn: '2025-03-04',
    });
    expect(row({})).toMatchObject({ acquiredOn: null, conditionGrade: null, forSale: false });
    expect(row({ trackingMode: 'unit' })).toMatchObject({ conditionGrade: 8, forSale: true });
  });
});
