import { afterEach, describe, expect, it } from 'vitest';
import {
  addPayment,
  CoreError,
  createItem,
  createOrder,
  createPack,
  createProduct,
  createReference,
  getItem,
  getItemPurchase,
  getOrder,
  listAudit,
  previewItemLineRemoval,
  recordTrackMovement,
  restoreItem,
  trashItemOffOrder,
  updateOrder,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function errorCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? e.code : `not a CoreError: ${String(e)}`;
  }
}

/** What the dialog sends back: the preview it showed. */
function seen(db: Parameters<typeof previewItemLineRemoval>[0], collectionId: string, itemId: string) {
  const r = previewItemLineRemoval(db, collectionId, itemId);
  return r
    ? {
        orderId: r.orderId,
        lineId: r.lineId,
        orderVersion: r.orderVersion,
        totalAfterMinor: r.totalAfterMinor,
        overpaidMinor: r.overpaidMinor,
      }
    : { orderId: 'none', lineId: 'none', orderVersion: 0, totalAfterMinor: 0, overpaidMinor: 0 };
}

function world(opts: { totalMinor?: number } = {}) {
  const s = setup();
  const shop = createReference(s.db, s.ctx, 'retailer', { name: 'Hobby Shop', kind: 'store' });
  const a = createItem(s.db, s.ctx, { category: 'rolling_stock' });
  const b = createItem(s.db, s.ctx, { category: 'rolling_stock' });
  const c = createItem(s.db, s.ctx, { category: 'rolling_stock' });
  const order = createOrder(s.db, s.ctx, {
    retailerId: shop.id,
    orderedOn: '2026-11-20',
    currency: 'USD',
    allocationMethod: 'even',
    subtotalMinor: 9000,
    shippingMinor: 900,
    totalMinor: opts.totalMinor ?? 9900,
    lines: [
      { kind: 'item', itemId: a.id, unitPriceMinor: 4000 },
      { kind: 'item', itemId: b.id, unitPriceMinor: 3000 },
      { kind: 'item', itemId: c.id, unitPriceMinor: 2000 },
    ],
  });
  return { ...s, shop, a, b, c, order };
}

describe('trashing an item off its order', () => {
  it('previews the new total, takes the line off, spreads shipping over the rest, and trashes the item', () => {
    const { db, ctx, a, b, c, order } = world();
    expect(previewItemLineRemoval(db, ctx.collectionId, a.id)).toMatchObject({
      orderId: order.id,
      lineTotalMinor: 4000,
      totalBeforeMinor: 9900,
      totalAfterMinor: 5900,
      totalFollows: true,
      linesLeft: 2,
      overpaidMinor: 0,
    });
    const after = trashItemOffOrder(db, ctx, a.id, seen(db, ctx.collectionId, a.id));
    expect(after.lines.map((l) => l.itemId)).toEqual([b.id, c.id]);
    expect(after).toMatchObject({ totalMinor: 5900, subtotalMinor: 5000, shippingMinor: 900, warnings: [] });
    // Allocation rewritten by the orders service: the shipping still adds up, over two lines now.
    expect(after.lines.reduce((sum, l) => sum + l.allocShippingMinor, 0)).toBe(900);
    expect(after.lines.map((l) => l.allocShippingMinor)).toEqual([450, 450]);
    expect(getItem(db, ctx.collectionId, a.id).deletedAt).not.toBeNull();
    expect(getItemPurchase(db, ctx.collectionId, a.id)).toBeNull();
    expect(listAudit(db, ctx.collectionId, { targetId: a.id })[0]?.action).toBe('delete');
    expect(listAudit(db, ctx.collectionId, { targetId: order.id })[0]?.action).toBe('update');
  });

  it('says when payments would be more than the new total, and keeps a line-tied payment for the whole order', () => {
    const { db, ctx, a, order } = world();
    const paid = addPayment(db, ctx, order.id, { kind: 'balance', paidOn: '2026-11-21', amountMinor: 9900 });
    const line = paid.lines.find((l) => l.itemId === a.id);
    addPayment(db, ctx, order.id, {
      kind: 'deposit',
      paidOn: '2026-11-20',
      amountMinor: 100,
      orderLineId: line?.id,
    });
    const preview = previewItemLineRemoval(db, ctx.collectionId, a.id);
    expect(preview).toMatchObject({ totalAfterMinor: 5900, overpaidMinor: 4100 });
    const after = trashItemOffOrder(db, ctx, a.id, seen(db, ctx.collectionId, a.id));
    expect(after.payments.map((p) => p.orderLineId)).toEqual([null, null]);
    expect(after.balanceDueMinor).toBe(-4100);
  });

  it('leaves a total that already disagreed with the lines as typed', () => {
    const { db, ctx, a, order } = world({ totalMinor: 9500 });
    expect(previewItemLineRemoval(db, ctx.collectionId, a.id)).toMatchObject({
      totalFollows: false,
      totalAfterMinor: 9500,
    });
    expect(trashItemOffOrder(db, ctx, a.id, seen(db, ctx.collectionId, a.id)).totalMinor).toBe(9500);
  });

  it("isn't offered for the only line on an order, or for an item on no order", () => {
    const { db, ctx, shop } = world();
    const solo = createItem(db, ctx, { category: 'rolling_stock' });
    const single = createOrder(db, ctx, {
      retailerId: shop.id,
      orderedOn: '2026-11-20',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: solo.id, unitPriceMinor: 1000 }],
    });
    expect(previewItemLineRemoval(db, ctx.collectionId, solo.id)).toBeNull();
    expect(
      errorCode(() =>
        trashItemOffOrder(db, ctx, solo.id, { ...seen(db, ctx.collectionId, solo.id), orderId: single.id }),
      ),
    ).toBe('validation_failed');
    expect(getItem(db, ctx.collectionId, solo.id).deletedAt).toBeNull();
    const loose = createItem(db, ctx, { category: 'rolling_stock' });
    expect(previewItemLineRemoval(db, ctx.collectionId, loose.id)).toBeNull();
  });

  it('changes nothing when the order changed since the dialog opened', () => {
    const { db, ctx, a, order } = world();
    const before = seen(db, ctx.collectionId, a.id);
    updateOrder(db, ctx, order.id, { version: order.version, notes: 'Changed in another tab' });
    expect(errorCode(() => trashItemOffOrder(db, ctx, a.id, before))).toBe('version_conflict');
    // A payment recorded since doesn't change the order's version, but does change the warning.
    const again = seen(db, ctx.collectionId, a.id);
    addPayment(db, ctx, order.id, { kind: 'balance', paidOn: '2026-11-21', amountMinor: 9900 });
    expect(errorCode(() => trashItemOffOrder(db, ctx, a.id, again))).toBe('version_conflict');
    // The same item on another order, with the same version number: not the order confirmed.
    expect(
      errorCode(() => trashItemOffOrder(db, ctx, a.id, { ...seen(db, ctx.collectionId, a.id), orderId: 'other' })),
    ).toBe('version_conflict');
    expect(getOrder(db, ctx.collectionId, order.id).lines).toHaveLength(3);
    expect(getItem(db, ctx.collectionId, a.id).deletedAt).toBeNull();
  });

  it('changes nothing when the line is used by a track movement', () => {
    const { db, ctx } = world();
    const straight = createProduct(db, ctx, { category: 'track', name: 'Straight', piecesPerPack: 4 }).product;
    const lot = createItem(db, ctx, { productId: straight.id, trackingMode: 'lot' });
    const order = createOrder(db, ctx, {
      orderedOn: '2026-11-20',
      currency: 'USD',
      lines: [
        { kind: 'item', itemId: lot.id, quantity: 3, unitPriceMinor: 899 },
        { kind: 'item', itemId: createItem(db, ctx, { category: 'structure' }).id, unitPriceMinor: 500 },
      ],
    });
    const move = { occurredOn: '2026-11-20', to: { bucket: 'sealed' }, packs: 3, reason: 'purchase' };
    recordTrackMovement(db, ctx, lot.id, { ...move, orderLineId: order.lines[0]?.id });
    expect(previewItemLineRemoval(db, ctx.collectionId, lot.id)).toBeNull();
    expect(errorCode(() => trashItemOffOrder(db, ctx, lot.id, seen(db, ctx.collectionId, lot.id)))).toBe(
      'validation_failed',
    );
    expect(getOrder(db, ctx.collectionId, order.id).lines).toHaveLength(2);
    expect(getItem(db, ctx.collectionId, lot.id).deletedAt).toBeNull();
  });

  it('takes a set off with its pieces', () => {
    const { db, ctx, shop, b } = world();
    const { pack, children } = createPack(db, ctx, {
      name: 'Set',
      children: [{ category: 'rolling_stock', quantity: 2 }],
    });
    const order = createOrder(db, ctx, {
      retailerId: shop.id,
      orderedOn: '2026-11-22',
      currency: 'USD',
      lines: [
        { kind: 'item', itemId: pack.id, unitPriceMinor: 5000 },
        { kind: 'item', itemId: createItem(db, ctx, { category: 'structure' }).id, unitPriceMinor: 500 },
      ],
    });
    // A piece has no line of its own: nothing to offer.
    expect(previewItemLineRemoval(db, ctx.collectionId, children[0]?.id ?? '')).toBeNull();
    trashItemOffOrder(db, ctx, pack.id, seen(db, ctx.collectionId, pack.id));
    for (const piece of children) expect(getItem(db, ctx.collectionId, piece.id).deletedAt).not.toBeNull();
    expect(getOrder(db, ctx.collectionId, order.id).lines).toHaveLength(1);
    expect(getItem(db, ctx.collectionId, b.id).deletedAt).toBeNull();
  });

  it("doesn't put the line back when the item is restored", () => {
    const { db, ctx, a, order } = world();
    trashItemOffOrder(db, ctx, a.id, seen(db, ctx.collectionId, a.id));
    expect(previewItemLineRemoval(db, ctx.collectionId, a.id)).toBeNull();
    restoreItem(db, ctx, a.id);
    expect(getItem(db, ctx.collectionId, a.id).deletedAt).toBeNull();
    expect(getItemPurchase(db, ctx.collectionId, a.id)).toBeNull();
    expect(getOrder(db, ctx.collectionId, order.id)).toMatchObject({ totalMinor: 5900 });
  });
});
