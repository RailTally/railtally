import { afterEach, describe, expect, it } from 'vitest';
import {
  addPayment,
  createItem,
  createOrder,
  getOrder,
  linkAttachment,
  registerAttachment,
  searchItems,
  unlinkAttachment,
  updatePayment,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const sha = (c: string) => c.repeat(64).slice(0, 64);
const file = (c: string) => ({
  sha256: sha(c),
  sizeBytes: 100,
  mimeType: 'application/pdf',
  originalFilename: `${c}.pdf`,
  widthPx: null,
  heightPx: null,
  hasThumbnail: false,
  metadataStripped: false,
});

describe('payments billed as separate shop orders', () => {
  it('keep their own shop order number and receipt, and search finds the item by either number', () => {
    const t = setup();
    const loco = createItem(t.db, t.ctx, { category: 'locomotive', name: 'SD70ACe', status: 'preordered' });
    const order = createOrder(t.db, t.ctx, {
      orderNumber: '4498310',
      orderedOn: '2026-03-01',
      status: 'open',
      currency: 'USD',
      totalMinor: 24999,
      lines: [{ kind: 'item', itemId: loco.id, unitPriceMinor: 24999 }],
    });
    const receipt = linkAttachment(t.db, t.ctx, registerAttachment(t.db, t.ctx, file('d')).id, {
      target: 'order',
      targetId: order.id,
    });
    const withDeposit = addPayment(t.db, t.ctx, order.id, {
      kind: 'deposit',
      paidOn: '2026-03-01',
      amountMinor: 2500,
      reference: '4410021',
      receiptLinkId: receipt.id,
    });
    expect(withDeposit.payments[0]).toMatchObject({ reference: '4410021', receiptLinkId: receipt.id });
    expect(withDeposit.balanceDueMinor).toBe(22499);

    // Either number finds the locomotive.
    expect(searchItems(t.db, t.collectionId, '4410021').map((h) => h.itemId)).toEqual([loco.id]);
    expect(searchItems(t.db, t.collectionId, '4498310').map((h) => h.itemId)).toEqual([loco.id]);

    // Removing the file from the order clears it from the payment.
    unlinkAttachment(t.db, t.ctx, receipt.id);
    expect(getOrder(t.db, t.collectionId, order.id).payments[0]?.receiptLinkId).toBeNull();
  });

  it('refuses a receipt from another order, and edits the shop number later', () => {
    const t = setup();
    const a = createOrder(t.db, t.ctx, { orderedOn: '2026-03-01', currency: 'USD', status: 'open', lines: [] });
    const b = createOrder(t.db, t.ctx, { orderedOn: '2026-03-01', currency: 'USD', status: 'open', lines: [] });
    const onB = linkAttachment(t.db, t.ctx, registerAttachment(t.db, t.ctx, file('e')).id, {
      target: 'order',
      targetId: b.id,
    });
    expect(() =>
      addPayment(t.db, t.ctx, a.id, { kind: 'deposit', paidOn: '2026-03-01', amountMinor: 100, receiptLinkId: onB.id }),
    ).toThrow(/isn't one of this order's files/);
    const paid = addPayment(t.db, t.ctx, a.id, { kind: 'deposit', paidOn: '2026-03-01', amountMinor: 100 });
    const id = paid.payments[0]?.id ?? '';
    expect(updatePayment(t.db, t.ctx, a.id, id, { reference: 'D-77' }).payments[0]?.reference).toBe('D-77');
    expect(() => updatePayment(t.db, t.ctx, a.id, id, { amountMinor: 5 })).toThrow();
  });
});

describe('payment amounts', () => {
  it('refuse $0: no deposit is no payment (decided 2026-12-08)', () => {
    const t = setup();
    const o = createOrder(t.db, t.ctx, { orderedOn: '2026-03-01', currency: 'USD', status: 'open', lines: [] });
    expect(() => addPayment(t.db, t.ctx, o.id, { kind: 'deposit', paidOn: '2026-03-01', amountMinor: 0 })).toThrow();
    expect(
      addPayment(t.db, t.ctx, o.id, { kind: 'deposit', paidOn: '2026-03-01', amountMinor: 1 }).payments,
    ).toHaveLength(1);
  });
});
