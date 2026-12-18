import { afterEach, describe, expect, it } from 'vitest';
import {
  approveDraftOrder,
  createDraftOrder,
  createProduct,
  createReference,
  dashboard,
  discardDraftOrder,
  getItem,
  getOrder,
  listOrderSummaries,
  listProducts,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function world() {
  const t = setup();
  const kato = createReference(t.db, t.ctx, 'manufacturer', { name: 'Kato' });
  const mwmr = createReference(t.db, t.ctx, 'retailer', { name: 'Midwest Model Railroad', kind: 'online' });
  return { ...t, kato, mwmr };
}

const receipt = {
  retailer: 'Midwest Model Railroad',
  orderNumber: 'MW-1001',
  orderedOn: '2026-11-20',
  lines: [
    { category: 'locomotive', name: 'SD40-2', maker: 'Kato', catalogNumber: '176-8521', unitPrice: 139.99 },
    { category: 'rolling_stock', name: 'Covered hopper', maker: 'Bowser', unitPrice: 24.5, quantity: 2 },
  ],
  shipping: 9.95,
  tax: 12.1,
};

describe('draft orders from a receipt', () => {
  it('makes a draft order with draft items, owing nothing until approved', () => {
    const w = world();
    const r = createDraftOrder(w.db, w.ctx, receipt);
    expect(r.order).toMatchObject({
      status: 'draft',
      retailerId: w.mwmr.id,
      orderNumber: 'MW-1001',
      subtotalMinor: 18899,
      totalMinor: 18899 + 995 + 1210,
    });
    expect(r.itemIds).toHaveLength(3);
    expect(r.unmatched).toMatchObject({ makers: ['Bowser'] });
    const loco = getItem(w.db, w.collectionId, r.itemIds[0] as string);
    expect(loco).toMatchObject({ status: 'draft', draftSource: 'mcp', acquiredOn: '2026-11-20', pricePaidMinor: null });
    expect(loco.notes).toContain('Added by Claude');
    const summary = listOrderSummaries(w.db, w.collectionId, {}).find((o) => o.id === r.order.id);
    expect(summary?.balanceDueMinor).toBe(0);
    expect(dashboard(w.db, w.collectionId).preorders.owedMinor).toBe(0);
  });

  it('warns about a repeated order number', () => {
    const w = world();
    createDraftOrder(w.db, w.ctx, receipt);
    expect(createDraftOrder(w.db, w.ctx, receipt).warnings[0]).toMatch(/MW-1001 already exists/);
  });

  it('approves as arrived (items owned) or still coming (items preordered)', () => {
    const w = world();
    const a = createDraftOrder(w.db, w.ctx, receipt);
    approveDraftOrder(w.db, w.ctx, a.order.id, { arrived: true });
    expect(getOrder(w.db, w.collectionId, a.order.id).status).toBe('complete');
    expect(a.itemIds.map((id) => getItem(w.db, w.collectionId, id).status)).toEqual(['owned', 'owned', 'owned']);

    const b = createDraftOrder(w.db, w.ctx, { ...receipt, orderNumber: 'MW-1002' });
    approveDraftOrder(w.db, w.ctx, b.order.id, { arrived: false });
    expect(getOrder(w.db, w.collectionId, b.order.id).status).toBe('open');
    expect(getItem(w.db, w.collectionId, b.itemIds[0] as string).status).toBe('preordered');
    expect(() => approveDraftOrder(w.db, w.ctx, b.order.id, { arrived: true })).toThrow(/not a draft/);
  });

  it('discards a draft order and its draft items', () => {
    const w = world();
    const r = createDraftOrder(w.db, w.ctx, receipt);
    discardDraftOrder(w.db, w.ctx, r.order.id);
    expect(getItem(w.db, w.collectionId, r.itemIds[0] as string).deletedAt).not.toBeNull();
    expect(listOrderSummaries(w.db, w.collectionId, {}).some((o) => o.id === r.order.id)).toBe(false);
  });
});

describe("Claude's drafts never create catalog products (rule 11, Codex review #11)", () => {
  it('keeps the maker and catalog number in the notes, and reuses a product you already have', () => {
    const w = world();
    const r = createDraftOrder(w.db, w.ctx, receipt);
    expect(listProducts(w.db, w.collectionId)).toHaveLength(0);
    const loco = getItem(w.db, w.collectionId, r.itemIds[0] as string);
    expect(loco.productId).toBeNull();
    expect(loco.notes).toContain('Maker: Kato');
    expect(loco.notes).toContain('176-8521');

    const known = createProduct(w.db, w.ctx, {
      category: 'locomotive',
      name: 'SD40-2',
      manufacturerId: w.kato.id,
      catalogNumber: '176-8521',
    }).product;
    const again = createDraftOrder(w.db, w.ctx, { ...receipt, orderNumber: 'MW-1002' });
    expect(getItem(w.db, w.collectionId, again.itemIds[0] as string).productId).toBe(known.id);
    expect(listProducts(w.db, w.collectionId)).toHaveLength(1);
  });

  // Makes 500 items before refusing: over 5 s when other tests run at the same time (2026-12-18).
  it('refuses one that would make more than 500 items, before making any (pre-beta review 2026-12-10)', () => {
    const w = world();
    const many = { ...receipt, lines: Array.from({ length: 6 }, (_, i) => ({ name: `Car ${i}`, quantity: 100 })) };
    let refused: unknown;
    try {
      createDraftOrder(w.db, w.ctx, many);
    } catch (err) {
      refused = err;
    }
    expect(refused).toMatchObject({ details: { fields: { lines: [expect.stringMatching(/at most 500 items/)] } } });
    expect(listOrderSummaries(w.db, w.collectionId, {})).toHaveLength(0);
    const fine = { ...receipt, lines: Array.from({ length: 5 }, (_, i) => ({ name: `Car ${i}`, quantity: 100 })) };
    expect(createDraftOrder(w.db, w.ctx, fine).itemIds).toHaveLength(500);
  }, 30_000);
});
