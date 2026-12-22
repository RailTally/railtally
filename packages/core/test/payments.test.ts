import { auditLog, payments } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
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
    // Kind and currency stay as recorded (date and amount can change: §13 2026-12-18).
    expect(() => updatePayment(t.db, t.ctx, a.id, id, { kind: 'refund' })).toThrow();
    expect(() => updatePayment(t.db, t.ctx, a.id, id, { currency: 'EUR' })).toThrow();
  });
});

describe("editing a payment's date and amount (data-model §13 2026-12-18)", () => {
  it('changes them with an audit entry, follows in the balance, and refuses less than a cent', () => {
    const t = setup();
    const item = createItem(t.db, t.ctx, { category: 'rolling_stock', status: 'preordered' });
    const order = createOrder(t.db, t.ctx, {
      orderedOn: '2026-03-01',
      currency: 'USD',
      status: 'open',
      subtotalMinor: 10000,
      totalMinor: 10000,
      lines: [{ kind: 'item', itemId: item.id, unitPriceMinor: 10000 }],
    });
    // An imported deposit got the import day.
    const paid = addPayment(t.db, t.ctx, order.id, { kind: 'deposit', paidOn: '2026-12-15', amountMinor: 1000 });
    const id = paid.payments[0]?.id ?? '';
    const edited = updatePayment(t.db, t.ctx, order.id, id, { paidOn: '2026-03-02', amountMinor: 2500 });
    expect(edited.payments[0]).toMatchObject({ paidOn: '2026-03-02', amountMinor: 2500, kind: 'deposit' });
    expect(edited.balanceDueMinor).toBe(7500);
    const audit = t.db.select().from(auditLog).where(eq(auditLog.targetId, order.id)).all();
    expect(audit.at(-1)?.changes).toEqual({
      'payment.paidOn': ['2026-12-15', '2026-03-02'],
      'payment.amountMinor': [1000, 2500],
    });
    expect(() => updatePayment(t.db, t.ctx, order.id, id, { amountMinor: 0 })).toThrow();
    expect(() => updatePayment(t.db, t.ctx, order.id, id, { paidOn: '2026-3-2' })).toThrow();
  });

  it('still answers a repeat of the first request as the same payment, never a second one', () => {
    const t = setup();
    const order = createOrder(t.db, t.ctx, { orderedOn: '2026-03-01', currency: 'USD', status: 'open', lines: [] });
    const first = {
      kind: 'deposit' as const,
      paidOn: '2026-03-01',
      amountMinor: 1000,
      requestId: '01937000-0000-7000-8000-000000000001',
    };
    const id = addPayment(t.db, t.ctx, order.id, first).payments[0]?.id ?? '';
    updatePayment(t.db, t.ctx, order.id, id, { amountMinor: 1200, paidOn: '2026-03-03' });
    const again = addPayment(t.db, t.ctx, order.id, first);
    expect(again.payments).toHaveLength(1);
    expect(again.payments[0]).toMatchObject({ amountMinor: 1200, paidOn: '2026-03-03' });
    // The same id for something else is still refused.
    expect(() => addPayment(t.db, t.ctx, order.id, { ...first, amountMinor: 999 })).toThrow();
  });
});

describe('payment repeats and the left-out tick', () => {
  it('refuses a repeat of the same request id with the tick changed', () => {
    const t = setup();
    const order = createOrder(t.db, t.ctx, { orderedOn: '2026-03-01', currency: 'USD', status: 'open', lines: [] });
    const first = {
      kind: 'payment' as const,
      paidOn: '2026-03-02',
      amountMinor: 1000,
      requestId: '01937000-0000-7000-8000-000000000002',
    };
    addPayment(t.db, t.ctx, order.id, first);
    expect(addPayment(t.db, t.ctx, order.id, first).payments).toHaveLength(1);
    expect(() => addPayment(t.db, t.ctx, order.id, { ...first, leftOutOfSpending: true })).toThrow();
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

  it('keeps matching a repeat of a payment recorded before request keys were kept, after an edit', () => {
    const t = setup();
    const order = createOrder(t.db, t.ctx, { orderedOn: '2026-03-01', currency: 'USD', status: 'open', lines: [] });
    const first = {
      kind: 'deposit' as const,
      paidOn: '2026-03-01',
      amountMinor: 1000,
      requestId: '01937000-0000-7000-8000-000000000002',
    };
    const id = addPayment(t.db, t.ctx, order.id, first).payments[0]?.id ?? '';
    // As recorded before migration 0028: a request id, no request key.
    t.db.update(payments).set({ requestKey: null }).where(eq(payments.id, id)).run();
    updatePayment(t.db, t.ctx, order.id, id, { amountMinor: 1200, paidOn: '2026-03-03' });
    expect(addPayment(t.db, t.ctx, order.id, first).payments).toHaveLength(1);
    // The corrected values with that id are another request, still refused.
    expect(() => addPayment(t.db, t.ctx, order.id, { ...first, amountMinor: 1200, paidOn: '2026-03-03' })).toThrow();
  });

  it('takes an edit with nothing in it as nothing to do (Codex review of 02f85bb)', () => {
    const t = setup();
    const order = createOrder(t.db, t.ctx, { orderedOn: '2026-03-01', currency: 'USD', status: 'open', lines: [] });
    const id =
      addPayment(t.db, t.ctx, order.id, { kind: 'deposit', paidOn: '2026-03-01', amountMinor: 1000 }).payments[0]?.id ??
      '';
    const res = updatePayment(t.db, t.ctx, order.id, id, {});
    expect(res.payments[0]).toMatchObject({ amountMinor: 1000, paidOn: '2026-03-01' });
  });
});
