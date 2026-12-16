// The for-sale list (FS1): asking price and sale note live only while an item is for sale,
// the items list can show just what's for sale, and its rows carry cost and value for pricing.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addValuation,
  changeItemStatus,
  createItem,
  createPack,
  createReference,
  deleteOrder,
  getItem,
  listItemSummaries,
  recordSale,
  showSnapshot,
  undoableStatusChange,
  undoStatusChange,
  updateItem,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const price = (amountMinor: number) => ({ amountMinor, currency: 'USD' });

describe('for sale', () => {
  it('keeps the asking price and sale note only while the item is for sale', () => {
    const { db, ctx, collectionId } = setup();
    const item = createItem(db, ctx, {
      category: 'rolling_stock',
      name: 'Hopper',
      forSale: true,
      askingPrice: price(3200),
      saleNote: 'Runs well',
    });
    expect(item).toMatchObject({ forSale: true, askingPriceMinor: 3200, saleNote: 'Runs well' });

    const off = updateItem(db, ctx, item.id, { version: item.version, forSale: false });
    expect(off).toMatchObject({ forSale: false, askingPriceMinor: null, askingCurrency: null, saleNote: null });

    // A note typed on an item that isn't for sale isn't kept.
    const noted = updateItem(db, ctx, item.id, { version: off.version, saleNote: 'Stray' });
    expect(noted.saleNote).toBeNull();

    // Created without the tick: nothing to keep either.
    const plain = createItem(db, ctx, { category: 'rolling_stock', askingPrice: price(100), saleNote: 'x' });
    expect(plain).toMatchObject({ askingPriceMinor: null, saleNote: null });

    // Editing other fields of an item for sale leaves its price and note alone.
    const again = updateItem(db, ctx, item.id, {
      version: noted.version,
      forSale: true,
      askingPrice: price(2500),
      saleNote: 'Box worn',
    });
    const renamed = updateItem(db, ctx, item.id, { version: again.version, name: 'Covered hopper' });
    expect(renamed).toMatchObject({ askingPriceMinor: 2500, saleNote: 'Box worn' });
    expect(getItem(db, collectionId, item.id).saleNote).toBe('Box worn');
  });

  it('refuses a sale note on counted track', () => {
    const { db, ctx } = setup();
    expect(() =>
      createItem(db, ctx, { category: 'track', name: 'Straight', trackingMode: 'lot', saleNote: 'Clean rails' }),
    ).toThrow();
  });

  it('lists only items for sale, with cost and latest value for pricing', () => {
    const { db, ctx, collectionId } = setup();
    const selling = createItem(db, ctx, {
      category: 'rolling_stock',
      name: 'Boxcar',
      costStatus: 'paid',
      pricePaid: price(2000),
      forSale: true,
      askingPrice: price(3000),
      saleNote: 'Mint in box',
    });
    createItem(db, ctx, { category: 'rolling_stock', name: 'Keeper' });
    addValuation(db, ctx, selling.id, { kind: 'replacement', amountMinor: 3500, asOfOn: '2026-01-01' });
    addValuation(db, ctx, selling.id, { kind: 'market', amountMinor: 2800, asOfOn: '2026-06-01' });

    const rows = listItemSummaries(db, collectionId, { status: ['owned'], forSale: true });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: selling.id,
      askingPriceMinor: 3000,
      askingCurrency: 'USD',
      saleNote: 'Mint in box',
      pricing: { costMinor: 2000, costCurrency: 'USD', valueMinor: 2800, valueCurrency: 'USD' },
    });

    // Other tabs carry no pricing, and no asking price on items that aren't for sale.
    const all = listItemSummaries(db, collectionId, { status: ['owned'] });
    expect(all).toHaveLength(2);
    expect(all.every((r) => r.pricing === null)).toBe(true);
    expect(all.find((r) => r.displayName === 'Keeper')?.askingPriceMinor).toBeNull();
  });

  it('takes the tick off a sold item but keeps its asking price and sale note for reference', () => {
    const { db, ctx, collectionId } = setup();
    const buyer = createReference(db, ctx, 'retailer', { name: 'Club member', kind: 'private_party' });
    const item = createItem(db, ctx, {
      category: 'locomotive',
      name: 'GP9',
      forSale: true,
      askingPrice: price(9000),
      saleNote: 'DCC ready',
    });
    recordSale(db, ctx, {
      retailerId: buyer.id,
      orderedOn: '2026-12-01',
      lines: [{ itemId: item.id, priceMinor: 8500 }],
    });
    expect(getItem(db, collectionId, item.id)).toMatchObject({
      status: 'sold',
      forSale: false,
      askingPriceMinor: 9000,
      askingCurrency: 'USD',
      saleNote: 'DCC ready',
    });
    expect(listItemSummaries(db, collectionId, { forSale: true })).toEqual([]);
  });

  it('a deleted sale gives the item back for sale, as it was', () => {
    const { db, ctx, collectionId } = setup();
    const buyer = createReference(db, ctx, 'retailer', { name: 'Club member', kind: 'private_party' });
    const item = createItem(db, ctx, {
      category: 'locomotive',
      name: 'GP9',
      forSale: true,
      askingPrice: price(9000),
      saleNote: 'DCC ready',
    });
    const sale = recordSale(db, ctx, {
      retailerId: buyer.id,
      orderedOn: '2026-12-01',
      lines: [{ itemId: item.id, priceMinor: 8500 }],
    });
    deleteOrder(db, ctx, sale.id);
    expect(getItem(db, collectionId, item.id)).toMatchObject({
      status: 'owned',
      forSale: true,
      askingPriceMinor: 9000,
      saleNote: 'DCC ready',
    });
    expect(listItemSummaries(db, collectionId, { forSale: true }).map((r) => r.id)).toEqual([item.id]);
  });

  it('coming back to owned puts the tick back only if leaving took it off', () => {
    const { db, ctx, collectionId } = setup();
    const item = createItem(db, ctx, {
      category: 'rolling_stock',
      name: 'Tank car',
      forSale: true,
      askingPrice: price(2500),
      saleNote: 'Weathered',
    });
    const traded = changeItemStatus(db, ctx, item.id, { to: 'traded', version: item.version });
    expect(traded).toMatchObject({
      forSale: false,
      askingPriceMinor: 2500,
      askingCurrency: 'USD',
      saleNote: 'Weathered',
    });
    const event = undoableStatusChange(db, collectionId, item.id);
    const back = undoStatusChange(db, ctx, item.id, { eventId: event?.id, version: traded.version });
    expect(back).toMatchObject({ status: 'owned', forSale: true, askingPriceMinor: 2500, saleNote: 'Weathered' });

    // Taken off sale by hand, then lost and found: nothing to put back.
    const off = updateItem(db, ctx, item.id, { version: back.version, forSale: false });
    const lost = changeItemStatus(db, ctx, item.id, { to: 'lost', version: off.version });
    const found = changeItemStatus(db, ctx, item.id, { to: 'owned', version: lost.version });
    expect(found).toMatchObject({ forSale: false, askingPriceMinor: null, saleNote: null });
    expect(listItemSummaries(db, collectionId, { forSale: true })).toEqual([]);
  });

  it('reads the newest move off owned, even when two share a millisecond (Codex Z3)', () => {
    const { db, ctx } = setup();
    const at = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at);
    try {
      const item = createItem(db, ctx, { category: 'rolling_stock', name: 'Tank car', forSale: true });
      const traded = changeItemStatus(db, ctx, item.id, { to: 'traded', version: item.version });
      const back = changeItemStatus(db, ctx, item.id, { to: 'owned', version: traded.version });
      expect(back.forSale).toBe(true);
      // Taken off sale by hand, then traded again in the same millisecond: nothing to put back.
      const off = updateItem(db, ctx, item.id, { version: back.version, forSale: false });
      const again = changeItemStatus(db, ctx, item.id, { to: 'traded', version: off.version });
      expect(changeItemStatus(db, ctx, item.id, { to: 'owned', version: again.version }).forSale).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it("selling a set takes its pieces' ticks off too, and keeps their prices", () => {
    const { db, ctx, collectionId } = setup();
    const buyer = createReference(db, ctx, 'retailer', { name: 'Club member', kind: 'private_party' });
    const { pack, children } = createPack(db, ctx, {
      category: 'rolling_stock',
      name: 'Coal set',
      status: 'owned',
      children: [
        { category: 'rolling_stock', name: 'Hopper A' },
        { category: 'rolling_stock', name: 'Hopper B' },
      ],
    });
    const piece = children[0];
    if (!piece) throw new Error('piece');
    updateItem(db, ctx, piece.id, { version: piece.version, forSale: true, askingPrice: price(1500), saleNote: 'x' });
    recordSale(db, ctx, {
      retailerId: buyer.id,
      orderedOn: '2026-12-01',
      lines: [{ itemId: pack.id, priceMinor: 5000 }],
    });
    expect(getItem(db, collectionId, piece.id)).toMatchObject({
      status: 'sold',
      forSale: false,
      askingPriceMinor: 1500,
      saleNote: 'x',
    });
  });

  it('puts the asking price and sale note in the show copy, only for items for sale', () => {
    const { db, ctx, collectionId } = setup();
    const selling = createItem(db, ctx, {
      category: 'rolling_stock',
      name: 'Boxcar',
      status: 'owned',
      forSale: true,
      askingPrice: price(3000),
      saleNote: 'Mint in box',
    });
    const kept = createItem(db, ctx, { category: 'rolling_stock', name: 'Keeper', status: 'owned' });
    const snap = showSnapshot(db, collectionId);
    expect(snap.items.find((i) => i.id === selling.id)).toMatchObject({
      forSale: true,
      askingPriceMinor: 3000,
      askingCurrency: 'USD',
      saleNote: 'Mint in box',
    });
    expect(snap.items.find((i) => i.id === kept.id)).toMatchObject({
      forSale: false,
      askingPriceMinor: null,
      saleNote: null,
    });
  });
});
