import { afterEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../src/auth/api-tokens.ts';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

describe('order routes', () => {
  it('creates an order, warns on a mismatch, takes payments, trashes and restores', async () => {
    const { send } = await ownerApp();
    const item = await body(send('POST', '/items', { category: 'rolling_stock' }));
    const res = await send('POST', '/orders', {
      orderedOn: '2026-11-20',
      currency: 'USD',
      shippingMinor: 500,
      totalMinor: 3000,
      lines: [{ kind: 'item', itemId: item.id, unitPriceMinor: 2495 }],
    });
    expect(res.status).toBe(201);
    const order = await body(res);
    expect(order.lines[0].allocShippingMinor).toBe(500);
    expect(order.warnings.map((w: { code: string }) => w.code)).toEqual(['total_mismatch']);

    const fixed = await body(send('PATCH', `/orders/${order.id}`, { version: 1, totalMinor: 2995 }));
    expect(fixed.warnings).toEqual([]);
    const paid = await body(
      send('POST', `/orders/${order.id}/payments`, { kind: 'payment', paidOn: '2026-11-20', amountMinor: 2995 }),
    );
    expect(paid.balanceDueMinor).toBe(0);
    expect((await body(send('GET', `/items/${item.id}/cost`))).totalMinor).toBe(2995);

    expect((await send('DELETE', `/orders/${order.id}`)).status).toBe(204);
    expect((await body(send('GET', '/trash'))).items.map((t: { type: string }) => t.type)).toEqual(['order']);
    expect((await send('POST', `/orders/${order.id}/restore`)).status).toBe(200);
    expect((await body(send('GET', '/orders?direction=purchase'))).items).toHaveLength(1);
  });

  it('a full-write token can neither approve a draft order by editing it nor discard it by deleting it', async () => {
    const t = await ownerApp();
    const token = createApiToken(t.db, {
      userId: t.userId,
      collectionId: t.collectionId,
      name: 'Claude',
      level: 'write',
      expiresInDays: null,
    }).token;
    const bearer = { authorization: `Bearer ${token}` };
    const draft = await body(t.send('POST', '/orders', { orderedOn: '2026-11-20', currency: 'USD', status: 'draft' }));
    const patched = await t.send('PATCH', `/orders/${draft.id}`, { version: draft.version, status: 'open' }, bearer);
    expect(patched.status).toBe(400);
    expect((await t.send('DELETE', `/orders/${draft.id}`, undefined, bearer)).status).toBe(403);
    expect((await body(t.send('GET', `/orders/${draft.id}`))).status).toBe('draft');
    // An ordinary order can still be deleted with the token.
    const open = await body(t.send('POST', '/orders', { orderedOn: '2026-11-20', currency: 'USD', status: 'open' }));
    expect((await t.send('DELETE', `/orders/${open.id}`, undefined, bearer)).status).toBe(204);
  });

  it("reads and sets an item's price paid", async () => {
    const { send } = await ownerApp();
    const item = await body(send('POST', '/items', { category: 'structure', name: 'Station' }));
    expect((await body(send('GET', `/items/${item.id}/purchase`))).purchase).toBeNull();
    // With no order, the price stays on the item (no order is created).
    const set = await body(send('PUT', `/items/${item.id}/price`, { amountMinor: 4599, currency: 'USD' }));
    expect(set.purchase).toBeNull();
    expect((await body(send('GET', '/orders'))).items).toHaveLength(0);
    expect((await body(send('GET', `/items/${item.id}`))).pricePaidMinor).toBe(4599);
    expect((await body(send('GET', `/items/${item.id}/cost`))).totalMinor).toBe(4599);
    expect((await body(send('PUT', `/items/${item.id}/price`, null))).purchase).toBeNull();
  });

  it('trashes an item off its order: preview, then the line comes off and the order stays', async () => {
    const t = await ownerApp();
    const a = await body(t.send('POST', '/items', { category: 'rolling_stock' }));
    const b = await body(t.send('POST', '/items', { category: 'rolling_stock' }));
    const order = await body(
      t.send('POST', '/orders', {
        orderedOn: '2026-11-20',
        currency: 'USD',
        totalMinor: 5000,
        lines: [
          { kind: 'item', itemId: a.id, unitPriceMinor: 3000 },
          { kind: 'item', itemId: b.id, unitPriceMinor: 2000 },
        ],
      }),
    );
    const { removal } = await body(t.send('GET', `/items/${a.id}/order-line-removal`));
    expect(removal).toMatchObject({ orderId: order.id, totalAfterMinor: 2000, overpaidMinor: 0 });
    // A draft-only token may not change an order this way.
    const token = createApiToken(t.db, {
      userId: t.userId,
      collectionId: t.collectionId,
      name: 'Claude',
      level: 'write:draft',
      expiresInDays: null,
    }).token;
    const bearer = { authorization: `Bearer ${token}` };
    const confirm = {
      orderId: removal.orderId,
      lineId: removal.lineId,
      orderVersion: removal.orderVersion,
      totalAfterMinor: removal.totalAfterMinor,
      overpaidMinor: removal.overpaidMinor,
    };
    const refused = await t.send('POST', `/items/${a.id}/trash-off-order`, confirm, bearer);
    expect(refused.status).toBe(403);
    const after = await body(t.send('POST', `/items/${a.id}/trash-off-order`, confirm));
    expect(after.lines.map((l: { itemId: string }) => l.itemId)).toEqual([b.id]);
    expect(after.totalMinor).toBe(2000);
    expect((await body(t.send('GET', '/trash'))).items.map((x: { type: string }) => x.type)).toEqual(['item']);
    // The order's only line left: not offered.
    expect((await body(t.send('GET', `/items/${b.id}/order-line-removal`))).removal).toBeNull();
    expect(
      (await t.send('POST', `/items/${b.id}/trash-off-order`, { ...confirm, orderVersion: after.version })).status,
    ).toBe(400);
  });

  it('answers a repeat of an order or a sale with the first one, by its Idempotency-Key (W12)', async () => {
    const { send, cookie } = await ownerApp();
    const order = {
      orderedOn: '2026-12-01',
      currency: 'USD',
      lines: [{ kind: 'parts', description: 'Trucks', quantity: 2, unitPriceMinor: 900 }],
    };
    const key = { cookie, 'idempotency-key': '01900000-0000-7000-8000-0000000000b2' };
    const first = await body(send('POST', '/orders', order, key));
    const again = await body(send('POST', '/orders', order, key));
    expect(again.id).toBe(first.id);
    // Other details under the same key: refused, nothing recorded.
    const other = await send('POST', '/orders', { ...order, orderedOn: '2026-12-02' }, key);
    expect(other.status).toBe(400);
    // Without a key, two posts are two orders, as before.
    await body(send('POST', '/orders', order));
    const all = await body(send('GET', '/orders'));
    expect((all.orders ?? all.items ?? all).length).toBe(2);
  });
});
