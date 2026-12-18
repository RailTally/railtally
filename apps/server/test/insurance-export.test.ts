import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanText, pretty } from '../src/insurance-export.ts';
import { silentLogger } from '../src/logger.ts';
import { startServer } from '../src/server.ts';
import { body, cleanups, runCleanups, tempConfig } from './helpers.ts';

afterEach(runCleanups);

async function running() {
  const server = await startServer(tempConfig(), { log: silentLogger, seed: null });
  cleanups.push(() => server.close());
  const res = await fetch(`${server.url}/api/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      method: 'local',
      username: 'admin',
      password: 'a long enough password',
      displayName: 'Pat Example',
      collectionName: 'Trains',
      baseCurrency: 'USD',
    }),
  });
  const { collection } = await body(res);
  const cookie =
    res.headers
      .getSetCookie()
      .map((l) => l.split(';')[0] ?? '')
      .find((p) => p.startsWith('railtally_session=') && p.length > 'railtally_session='.length) ?? '';
  const origin = 'http://localhost:8080';
  const c = `/api/collections/${collection.id}`;
  const call = (method: string, path: string, payload?: unknown) =>
    fetch(`${server.url}${c}${path}`, {
      method,
      headers: { cookie, origin, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  const upload = async (target: string, targetId: string, file: File, tag?: string) => {
    const form = new FormData();
    form.set('file', file);
    form.set('target', target);
    form.set('targetId', targetId);
    if (tag) form.set('tag', tag);
    return body(fetch(`${server.url}${c}/attachments`, { method: 'POST', headers: { cookie, origin }, body: form }));
  };
  return { call, upload };
}

describe('insurance export', () => {
  it('downloads a PDF, a CSV with the values and their basis, and a ZIP with photos and receipts', async () => {
    const t = await running();
    const loco = await body(
      t.call('POST', '/items', { category: 'locomotive', name: 'GP38-2 “Geep”', status: 'owned' }),
    );
    const car = await body(
      t.call('POST', '/items', { category: 'rolling_stock', name: 'PS-1 boxcar', status: 'owned' }),
    );
    await body(
      t.call('POST', `/items/${loco.id}/valuations`, {
        kind: 'replacement',
        amountMinor: 25000,
        asOfOn: '2026-11-01',
        source: 'msrp',
      }),
    );
    await body(t.call('PUT', `/items/${car.id}/price`, { amountMinor: 3000, currency: 'USD' }));
    const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#2e5e47' } })
      .jpeg()
      .toBuffer();
    await t.upload('item', loco.id, new File([new Uint8Array(photo)], 'front.jpg'));
    const order = await body(
      t.call('POST', '/orders', {
        orderedOn: '2026-10-01',
        currency: 'USD',
        orderNumber: 'A-1',
        totalMinor: 3000,
        lines: [{ kind: 'item', itemId: car.id, unitPriceMinor: 3000 }],
      }),
    );
    const scan = await sharp({ create: { width: 40, height: 60, channels: 3, background: '#ffffff' } })
      .jpeg()
      .toBuffer();
    await t.upload('order', order.id, new File([new Uint8Array(scan)], 'receipt.jpg'), 'invoice');

    const pdf = await t.call('GET', '/export/insurance.pdf');
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');

    const csv = await (await t.call('GET', '/export/insurance.csv?values=both')).text();
    expect(csv.split('\n')[0]).toContain('Replacement value');
    expect(csv.split('\n')[0]).toContain('Actual cash value');
    expect(csv).toContain('250.00');
    expect(csv).toContain('purchase cost (no valuation)');
    expect(csv).toContain('MSRP / list price, as of 2026-11-01');

    const zip = unzipSync(new Uint8Array(await (await t.call('GET', '/export/insurance.zip')).arrayBuffer()));
    const names = Object.keys(zip);
    expect(names.some((n) => /^insurance-inventory-\d{4}-\d{2}-\d{2}\.pdf$/.test(n))).toBe(true);
    expect(names.some((n) => n.endsWith('.csv'))).toBe(true);
    expect(names.some((n) => /^photos\/0\d GP38-2 Geep\/01 front\.jpg$/.test(n))).toBe(true);
    expect(names.some((n) => /^receipts\/orders\/2026-10-01 #A-1\/01 receipt\.jpg$/.test(n))).toBe(true);
  });

  it('adds other costs (expense lines) to the summary, the CSV and the ZIP when spend tracking is on', async () => {
    const t = await running();
    const car = await body(
      t.call('POST', '/items', { category: 'rolling_stock', name: 'PS-1 boxcar', status: 'owned' }),
    );
    await body(t.call('PUT', `/items/${car.id}/price`, { amountMinor: 3000, currency: 'USD' }));
    expect((await t.call('PATCH', '/settings', { 'spend_tracking.enabled': true })).status).toBe(200);
    const benchwork = await body(t.call('POST', '/reference/expense_category', { name: 'Benchwork' }));
    const order = await body(
      t.call('POST', '/orders', {
        orderedOn: '2026-05-02',
        currency: 'USD',
        orderNumber: 'B-7',
        totalMinor: 87500,
        lines: [
          { kind: 'expense', expenseCategoryId: benchwork.id, description: 'L-girder kit', unitPriceMinor: 87500 },
        ],
      }),
    );
    const scan = await sharp({ create: { width: 40, height: 60, channels: 3, background: '#ffffff' } })
      .jpeg()
      .toBuffer();
    await t.upload('order', order.id, new File([new Uint8Array(scan)], 'lumber.jpg'), 'invoice');

    const summary = await body(t.call('GET', '/export/insurance-summary'));
    expect(summary.otherCosts).toEqual({ included: true, count: 1, totalMinor: 87500, leftOut: 0 });
    expect(summary.totals.byKind.replacement.totalMinor).toBe(3000);
    expect(summary.grandTotalMinor).toEqual({ replacement: 90500 });
    const without = await body(t.call('GET', '/export/insurance-summary?other=0'));
    expect(without.otherCosts.included).toBe(false);
    expect(without.grandTotalMinor).toEqual({ replacement: 3000 });

    const csv = await (await t.call('GET', '/export/insurance.csv')).text();
    expect(csv).toContain('L-girder kit (Benchwork),Other cost');
    expect(csv).toContain('875.00');

    const pdf = await t.call('GET', '/export/insurance.pdf');
    expect(pdf.status).toBe(200);

    const zip = unzipSync(new Uint8Array(await (await t.call('GET', '/export/insurance.zip')).arrayBuffer()));
    expect(Object.keys(zip).some((n) => /^receipts\/orders\/2026-05-02 #B-7\/01 lumber\.jpg$/.test(n))).toBe(true);
  });

  it("keeps two orders' receipts apart in the ZIP when the orders share a date and no order number", async () => {
    const t = await running();
    expect((await t.call('PATCH', '/settings', { 'spend_tracking.enabled': true })).status).toBe(200);
    const benchwork = await body(t.call('POST', '/reference/expense_category', { name: 'Benchwork' }));
    const scan = (background: string) =>
      sharp({ create: { width: 40, height: 60, channels: 3, background } })
        .jpeg()
        .toBuffer();
    for (const [price, colour] of [
      [5000, '#ffffff'],
      [7000, '#000000'],
    ] as const) {
      const order = await body(
        t.call('POST', '/orders', {
          orderedOn: '2026-06-01',
          currency: 'USD',
          totalMinor: price,
          lines: [{ kind: 'expense', expenseCategoryId: benchwork.id, description: 'Lumber', unitPriceMinor: price }],
        }),
      );
      await t.upload('order', order.id, new File([new Uint8Array(await scan(colour))], 'receipt.jpg'), 'invoice');
    }
    const zip = unzipSync(new Uint8Array(await (await t.call('GET', '/export/insurance.zip')).arrayBuffer()));
    const receipts = Object.keys(zip)
      .filter((n) => n.startsWith('receipts/orders/'))
      .sort();
    expect(receipts).toEqual([
      'receipts/orders/2026-06-01 (2)/01 receipt.jpg',
      'receipts/orders/2026-06-01/01 receipt.jpg',
    ]);
  });

  it('refuses a bad value choice', async () => {
    const t = await running();
    expect((await t.call('GET', '/export/insurance.csv?values=market')).status).toBe(400);
  });

  it('prints money the built-in font can show: symbols when it can, else the currency code', () => {
    expect(pretty(123450, 'USD')).toBe('$1,234.50');
    expect(pretty(1200, 'GBP')).toBe('£12.00');
    expect(pretty(3000, 'JPY')).toBe('¥3,000');
    expect(pretty(1200, 'EUR')).toBe('€12.00');
    expect(pretty(1200, 'INR')).toBe('INR 12.00');
  });

  it('keeps PDF text within what the built-in font can show', () => {
    expect(cleanText('“Geep” – 5½ … ✓ €')).toBe('“Geep” – 5½ … ? €');
  });
});
