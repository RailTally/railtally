// Order and billing fixes from the Codex whole-repo review of 2026-12-08
// (numbered as in its triage list: #7, #9, #27, #32, #34, #43).

import { afterEach, describe, expect, it } from 'vitest';
import {
  addModification,
  addPayment,
  billItems,
  CoreError,
  createItem,
  createOrder,
  getOrder,
  itemCost,
  linkAttachment,
  registerAttachment,
  removeModification,
  searchItems,
  updateOrder,
  updatePayment,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

function errorOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof CoreError ? (e.messageKey ?? e.code) : `not a CoreError: ${String(e)}`;
  }
}

const pdf = (c: string) => ({
  sha256: c.repeat(64).slice(0, 64),
  sizeBytes: 100,
  mimeType: 'application/pdf',
  originalFilename: `${c}.pdf`,
  widthPx: null,
  heightPx: null,
  hasThumbnail: false,
  metadataStripped: false,
});

describe('a line edited to a different item (#7)', () => {
  it('refuses to change the item while the line has a payment (the maintainer, 2026-12-08)', () => {
    const { db, ctx } = setup();
    const a = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const b = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const c = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    let order = createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      totalMinor: 3000,
      lines: [
        { kind: 'item', itemId: c.id, unitPriceMinor: 2000 },
        { kind: 'item', itemId: a.id, unitPriceMinor: 1000 },
      ],
    });
    const lineC = order.lines.find((l) => l.itemId === c.id)?.id as string;
    const line = order.lines.find((l) => l.itemId === a.id)?.id as string;
    order = addPayment(db, ctx, order.id, {
      kind: 'deposit',
      paidOn: '2026-06-01',
      amountMinor: 50,
      orderLineId: line,
    });
    const change = (version: number) =>
      updateOrder(db, ctx, order.id, {
        version,
        lines: [
          { id: lineC, kind: 'item', itemId: c.id, unitPriceMinor: 2000 },
          { id: line, kind: 'item', itemId: b.id, unitPriceMinor: 1000 },
        ],
      });
    let err: unknown;
    try {
      change(order.version);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CoreError);
    expect((err as CoreError).messageKey).toBe('orders.changedLineHasPayment');
    // Points at the changed line's item box (the second line).
    expect(Object.keys(((err as CoreError).details?.fields ?? {}) as object)).toEqual(['lines.1.itemId']);
    // Nothing changed.
    expect(getOrder(db, ctx.collectionId, order.id).lines.map((l) => l.itemId)).toEqual([c.id, a.id]);

    // After moving the deposit to the whole order, the change goes through as a new line.
    const payment = order.payments[0]?.id as string;
    order = updatePayment(db, ctx, order.id, payment, { orderLineId: null });
    order = change(order.version);
    const newLine = order.lines.find((l) => l.itemId === b.id);
    expect(newLine?.id).not.toBe(line);
    expect(order.payments[0]?.orderLineId).toBeNull();
  });

  it('refuses removing a paid line and adding another in one save, but allows the removal alone', () => {
    const { db, ctx } = setup();
    const a = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const b = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const c = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    let order = createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      lines: [
        { kind: 'item', itemId: c.id, unitPriceMinor: 2000 },
        { kind: 'item', itemId: a.id, unitPriceMinor: 1000 },
      ],
    });
    const lineC = order.lines.find((l) => l.itemId === c.id)?.id as string;
    const line = order.lines.find((l) => l.itemId === a.id)?.id as string;
    order = addPayment(db, ctx, order.id, {
      kind: 'deposit',
      paidOn: '2026-06-01',
      amountMinor: 50,
      orderLineId: line,
    });
    const keepC = { id: lineC, kind: 'item' as const, itemId: c.id, unitPriceMinor: 2000 };
    expect(
      errorOf(() =>
        updateOrder(db, ctx, order.id, {
          version: order.version,
          lines: [keepC, { kind: 'item', itemId: b.id, unitPriceMinor: 1000 }],
        }),
      ),
    ).toBe('orders.removedLineHasPayment');
    // Removing it on its own: the payment counts for the whole order (unchanged behaviour).
    order = updateOrder(db, ctx, order.id, { version: order.version, lines: [keepC] });
    expect(order.lines.map((l) => l.itemId)).toEqual([c.id]);
    expect(order.payments[0]?.orderLineId).toBeNull();
  });

  it('points at the changed line by its place in what was sent, even with a billed preorder line before it', () => {
    const { db, ctx } = setup();
    const a = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const b = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    const p = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    createOrder(db, ctx, {
      orderedOn: '2026-05-01',
      currency: 'USD',
      status: 'open',
      lines: [{ kind: 'item', itemId: p.id, unitPriceMinor: 500 }],
    });
    let order = createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 1000 }],
    });
    const line = order.lines[0]?.id as string;
    order = addPayment(db, ctx, order.id, {
      kind: 'deposit',
      paidOn: '2026-06-01',
      amountMinor: 50,
      orderLineId: line,
    });
    let err: unknown;
    try {
      updateOrder(db, ctx, order.id, {
        version: order.version,
        lines: [
          { kind: 'item', itemId: p.id, unitPriceMinor: 500 },
          { id: line, kind: 'item', itemId: b.id, unitPriceMinor: 1000 },
        ],
      });
    } catch (e) {
      err = e;
    }
    expect((err as CoreError).messageKey).toBe('orders.changedLineHasPayment');
    expect(Object.keys(((err as CoreError).details?.fields ?? {}) as object)).toEqual(['lines.1.itemId']);
  });

  it('keeps the line (and its deposit) when only the price changes', () => {
    const { db, ctx } = setup();
    const a = createItem(db, ctx, { category: 'locomotive', status: 'preordered' });
    let order = createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 1000 }],
    });
    const line = order.lines[0]?.id as string;
    order = addPayment(db, ctx, order.id, {
      kind: 'deposit',
      paidOn: '2026-06-01',
      amountMinor: 50,
      orderLineId: line,
    });
    order = updateOrder(db, ctx, order.id, {
      version: order.version,
      lines: [{ id: line, kind: 'item', itemId: a.id, unitPriceMinor: 1200 }],
    });
    expect(order.lines[0]?.id).toBe(line);
    expect(order.payments[0]?.orderLineId).toBe(line);
  });

  it('refuses the change, without a database error, when a trashed modification uses the line', () => {
    const { db, ctx } = setup();
    const a = createItem(db, ctx, { category: 'locomotive' });
    const b = createItem(db, ctx, { category: 'locomotive' });
    const order = createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: a.id, unitPriceMinor: 1000 }],
    });
    const line = order.lines[0]?.id as string;
    const [mod] = addModification(db, ctx, [a.id], { kind: 'truck_swap' });
    db.$client.prepare('update modifications set source_order_line_id = ?').run(line);
    removeModification(db, ctx, mod?.id as string);
    expect(
      errorOf(() =>
        updateOrder(db, ctx, order.id, {
          version: order.version,
          lines: [{ id: line, kind: 'item', itemId: b.id, unitPriceMinor: 1000 }],
        }),
      ),
    ).toBe('orders.removedLineUsedTrack');
  });
});

describe('sales go through the sale services (#9)', () => {
  it('refuses a sale with item lines made as a plain order', () => {
    const { db, ctx } = setup();
    const loco = createItem(db, ctx, { category: 'locomotive' });
    expect(
      errorOf(() =>
        createOrder(db, ctx, {
          direction: 'sale',
          orderedOn: '2026-06-01',
          currency: 'USD',
          status: 'complete',
          lines: [{ kind: 'item', itemId: loco.id, unitPriceMinor: 1000 }],
        }),
      ),
    ).toBe('orders.saleUseSaleFlow');
  });
});

describe('billing a foreign-currency preorder on a new order (#27)', () => {
  it('keeps the rate the preorder order had, so the cost stays known', () => {
    const { db, ctx } = setup();
    const car = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'CAD',
      fxRateToBase: 0.75,
      status: 'open',
      totalMinor: 1000,
      lines: [{ kind: 'item', itemId: car.id, unitPriceMinor: 1000 }],
    });
    const billed = billItems(db, ctx, {
      items: [{ itemId: car.id }],
      target: { kind: 'new', orderedOn: '2026-07-01' },
    });
    expect(billed.currency).toBe('CAD');
    expect(billed.fxRateToBase).toBe(0.75);
    expect(itemCost(db, ctx.collectionId, car.id).totalMinor).toBe(750);
  });
});

describe("a preorder's coupon billed onto an order with other items (#8)", () => {
  it("stays with the billed item and doesn't change the other items' cost", () => {
    const { db, ctx } = setup();
    const car = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    const kept = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    const other = createItem(db, ctx, { category: 'locomotive' });
    createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      allocationMethod: 'by_price',
      discountMinor: 200,
      shippingMinor: 100,
      totalMinor: 1900,
      lines: [
        { kind: 'item', itemId: car.id, unitPriceMinor: 1000 },
        { kind: 'item', itemId: kept.id, unitPriceMinor: 1000 },
      ],
    });
    const target = createOrder(db, ctx, {
      orderedOn: '2026-07-01',
      currency: 'USD',
      status: 'open',
      totalMinor: 3000,
      lines: [{ kind: 'item', itemId: other.id, unitPriceMinor: 3000 }],
    });
    const carBefore = itemCost(db, ctx.collectionId, car.id).totalMinor;
    expect(carBefore).toBe(1000 - 100 + 50);
    const billed = billItems(db, ctx, {
      items: [{ itemId: car.id }],
      target: { kind: 'existing', orderId: target.id },
    });
    expect(billed).toMatchObject({ discountMinor: 0, shippingMinor: 0, totalMinor: 3000 + 950 });
    expect(billed.warnings).toEqual([]);
    expect(itemCost(db, ctx.collectionId, other.id).totalMinor).toBe(3000);
    expect(itemCost(db, ctx.collectionId, car.id).totalMinor).toBe(carBefore);
    expect(itemCost(db, ctx.collectionId, kept.id).totalMinor).toBe(1000 - 100 + 50);
  });
});

describe('a carried coupon on a new order whose total is the shop’s own figure', () => {
  it('keeps the subtotal matching the lines (only the total is flagged)', () => {
    const { db, ctx } = setup();
    const car = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      discountMinor: 100,
      totalMinor: 900,
      lines: [{ kind: 'item', itemId: car.id, unitPriceMinor: 1000 }],
    });
    const billed = billItems(db, ctx, {
      items: [{ itemId: car.id }],
      target: { kind: 'new', orderedOn: '2026-07-01', shippingMinor: 50, totalMinor: 1000 },
    });
    expect(billed.subtotalMinor).toBe(900);
    expect(billed.totalMinor).toBe(1000);
    expect(billed.warnings.map((w) => w.code)).toEqual(['total_mismatch']);
  });

  it('and the other way round: a right total follows though the subtotal was off', () => {
    const { db, ctx } = setup();
    const car = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    const other = createItem(db, ctx, { category: 'locomotive' });
    createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      discountMinor: 100,
      totalMinor: 900,
      lines: [{ kind: 'item', itemId: car.id, unitPriceMinor: 1000 }],
    });
    const target = createOrder(db, ctx, {
      orderedOn: '2026-07-01',
      currency: 'USD',
      status: 'open',
      // As on the shop's invoice, which already counts the preordered car (keepTotals).
      subtotalMinor: 3999,
      totalMinor: 4000,
      lines: [{ kind: 'item', itemId: other.id, unitPriceMinor: 3000 }],
    });
    const billed = billItems(db, ctx, {
      items: [{ itemId: car.id }],
      target: { kind: 'existing', orderId: target.id, keepTotals: true },
    });
    expect(billed.totalMinor).toBe(4000 - 100);
    expect(billed.warnings.map((w) => w.code)).toEqual(['subtotal_mismatch']);
  });
});

describe('a billed deposit keeps its receipt (#32)', () => {
  it('the receipt comes along to the billing order', () => {
    const { db, ctx } = setup();
    const car = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    const pre = createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      totalMinor: 1000,
      lines: [{ kind: 'item', itemId: car.id, unitPriceMinor: 1000 }],
    });
    const receipt = linkAttachment(db, ctx, registerAttachment(db, ctx, pdf('f')).id, {
      target: 'order',
      targetId: pre.id,
    });
    addPayment(db, ctx, pre.id, {
      kind: 'deposit',
      paidOn: '2026-06-01',
      amountMinor: 100,
      orderLineId: pre.lines[0]?.id,
      receiptLinkId: receipt.id,
    });
    const billed = billItems(db, ctx, {
      items: [{ itemId: car.id }],
      target: { kind: 'new', orderedOn: '2026-07-01' },
    });
    const deposit = billed.payments.find((p) => p.kind === 'deposit');
    expect(deposit?.receiptLinkId).toBeTruthy();
    expect(deposit?.receiptLinkId).not.toBe(receipt.id);
    // The new link is one of the billing order's files, for the same file.
    const again = addPayment(db, ctx, billed.id, {
      kind: 'payment',
      paidOn: '2026-07-01',
      amountMinor: 1,
      receiptLinkId: deposit?.receiptLinkId,
    });
    expect(again.payments).toHaveLength(2);
  });
});

describe('search after removing an order line (#34)', () => {
  it("no longer finds the removed item by the order's number", () => {
    const { db, ctx } = setup();
    const loco = createItem(db, ctx, { category: 'locomotive', name: 'GP38-2' });
    let order = createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      orderNumber: 'ABC90333',
      currency: 'USD',
      lines: [{ kind: 'item', itemId: loco.id, unitPriceMinor: 1000 }],
    });
    expect(searchItems(db, ctx.collectionId, 'ABC90333').map((h) => h.itemId)).toEqual([loco.id]);
    order = updateOrder(db, ctx, order.id, { version: order.version, lines: [] });
    expect(searchItems(db, ctx.collectionId, 'ABC90333')).toEqual([]);
  });
});

describe('very large line totals (#43)', () => {
  it('refuses quantity × price beyond the largest amount instead of rounding it', () => {
    const { db, ctx } = setup();
    expect(
      errorOf(() =>
        createOrder(db, ctx, {
          orderedOn: '2026-06-01',
          currency: 'USD',
          lines: [{ kind: 'parts', description: 'Flex track', quantity: 10_001, unitPriceMinor: 999_999_999_999 }],
        }),
      ),
    ).toBe('validation.someFieldsValid');
  });
});

it('the order view after these edits still reads back', () => {
  const { db, ctx } = setup();
  const o = createOrder(db, ctx, { orderedOn: '2026-06-01', currency: 'USD', lines: [] });
  expect(getOrder(db, ctx.collectionId, o.id).id).toBe(o.id);
});

describe('a payment sent twice (its reply lost)', () => {
  it('is recorded once when it carries the same request id', () => {
    const { db, ctx } = setup();
    const order = createOrder(db, ctx, { orderedOn: '2026-06-01', currency: 'USD', status: 'open', totalMinor: 1000 });
    const deposit = {
      kind: 'deposit',
      paidOn: '2026-06-01',
      amountMinor: 200,
      requestId: '0190a0b0-0000-7000-8000-0000000000aa',
    };
    addPayment(db, ctx, order.id, deposit);
    const again = addPayment(db, ctx, order.id, deposit);
    expect(again.payments).toHaveLength(1);
    expect(again.balanceDueMinor).toBe(800);
    // Without an id, or with another, it's another payment.
    expect(addPayment(db, ctx, order.id, { ...deposit, requestId: undefined }).payments).toHaveLength(2);
    expect(
      addPayment(db, ctx, order.id, { ...deposit, requestId: '0190a0b0-0000-7000-8000-0000000000bb' }).payments,
    ).toHaveLength(3);
    // An id is unique in the collection, and sent for another order it's a mistake: refused,
    // never answered as if that order's deposit were saved (Codex adversarial review
    // 2026-12-09, batch 6). (A repeat after billing moved the payment names the first order.)
    const other = createOrder(db, ctx, { orderedOn: '2026-06-01', currency: 'USD', status: 'open', totalMinor: 1000 });
    expect(errorOf(() => addPayment(db, ctx, other.id, deposit))).toBe('orders.paymentRequestReused');
    expect(getOrder(db, ctx.collectionId, other.id).payments).toHaveLength(0);
    expect(errorOf(() => addPayment(db, ctx, order.id, { ...deposit, requestId: 'not-a-uuid' }))).toBe(
      'validation.someFieldsValid',
    );
  });
});

describe('a payment repeat after billing moved it, or a reused id', () => {
  it('recognises the repeat even though its line has moved; refuses another payment under the same id', () => {
    const { db, ctx } = setup();
    const car = createItem(db, ctx, { category: 'rolling_stock', status: 'preordered' });
    const preorder = createOrder(db, ctx, {
      orderedOn: '2026-06-01',
      currency: 'USD',
      status: 'open',
      totalMinor: 1000,
      lines: [{ kind: 'item', itemId: car.id, unitPriceMinor: 1000 }],
    });
    const deposit = {
      kind: 'deposit',
      paidOn: '2026-06-01',
      amountMinor: 200,
      orderLineId: preorder.lines[0]?.id,
      requestId: '0190a0b0-0000-7000-8000-0000000000cc',
    };
    addPayment(db, ctx, preorder.id, deposit);
    // Billed on its own order before the repeat arrives: the line and its deposit move there.
    const billed = billItems(db, ctx, {
      items: [{ itemId: car.id }],
      target: { kind: 'new', orderedOn: '2026-07-01' },
    });
    expect(billed.payments).toHaveLength(1);
    expect(() => addPayment(db, ctx, preorder.id, deposit)).not.toThrow();
    expect(getOrder(db, ctx.collectionId, billed.id).payments).toHaveLength(1);
    // Another amount under the same id is refused, not quietly "saved".
    expect(errorOf(() => addPayment(db, ctx, billed.id, { ...deposit, orderLineId: null, amountMinor: 300 }))).toBe(
      'orders.paymentRequestReused',
    );
  });
});
