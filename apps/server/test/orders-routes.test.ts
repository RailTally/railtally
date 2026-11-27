import { afterEach, describe, expect, it } from 'vitest';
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
});
