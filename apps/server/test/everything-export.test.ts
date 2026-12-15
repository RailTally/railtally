import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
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

describe('export everything', () => {
  it('downloads one zip with the CSVs, photos, receipts, other files, an index and a README', async () => {
    const t = await running();
    const loco = await body(
      t.call('POST', '/items', { category: 'locomotive', name: 'GP38-2 “Geep”', status: 'owned' }),
    );
    const sold = await body(
      t.call('POST', '/items', { category: 'rolling_stock', name: 'PS-1 boxcar', status: 'owned' }),
    );
    await body(t.call('POST', '/items', { category: 'structure', name: 'Station', status: 'wishlist' }));
    const jpeg = async (background: string) =>
      new Uint8Array(
        await sharp({ create: { width: 40, height: 30, channels: 3, background } })
          .jpeg()
          .toBuffer(),
      );
    await t.upload('item', loco.id, new File([await jpeg('#2e5e47')], 'front.jpg'));
    await t.upload('item', loco.id, new File([await jpeg('#ffffff')], 'appraisal.jpg'), 'appraisal');
    await t.upload(
      'item',
      loco.id,
      new File([new TextEncoder().encode('%PDF-1.4 manual')], 'manual.pdf', { type: 'application/pdf' }),
      'manual',
    );
    const order = await body(
      t.call('POST', '/orders', {
        orderedOn: '2026-10-01',
        currency: 'USD',
        orderNumber: 'A-1',
        totalMinor: 3000,
        lines: [{ kind: 'item', itemId: sold.id, unitPriceMinor: 3000 }],
      }),
    );
    await t.upload('order', order.id, new File([await jpeg('#eeeeee')], 'receipt.jpg'), 'invoice');

    const res = await t.call('GET', '/export/everything.zip');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toMatch(/filename="railtally-everything-\d{4}-\d{2}-\d{2}\.zip"/);
    const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const names = Object.keys(zip).sort();
    const tail = (id: string) => id.replace(/-/g, '').slice(-8);
    expect(names).toEqual(
      [
        'README.txt',
        'files.csv',
        'items.csv',
        'order-lines.csv',
        'orders.csv',
        `other-files/GP38-2 Geep (${tail(loco.id)})/01 manual.pdf`,
        `photos/GP38-2 Geep (${tail(loco.id)})/01 front.jpg`,
        `receipts/items/GP38-2 Geep (${tail(loco.id)})/01 appraisal.jpg`,
        `receipts/orders/2026-10-01 #A-1 (${tail(order.id)})/01 receipt.jpg`,
      ].sort(),
    );
    const read = (name: string) => new TextDecoder().decode(zip[name]);
    // Every item, whatever its status (the wishlist station too), as Items → Export CSV has it.
    const items = read('items.csv');
    expect(items).toContain('Station,structure,wishlist');
    expect(items.trim().split('\r\n')).toHaveLength(4);
    expect(read('orders.csv')).toContain('30.00');
    const lines = read('order-lines.csv').trim().split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(sold.id);
    expect(lines[1]).toContain(order.id);
    const index = read('files.csv');
    expect(index).toContain(
      `photos/GP38-2 Geep (${tail(loco.id)})/01 front.jpg,,photo,item,GP38-2 “Geep”,${loco.id},front.jpg`,
    );
    expect(read('README.txt')).toContain('items.csv');
    expect(read('README.txt')).not.toContain('{{');
  });

  it('refuses a request without a sign-in', async () => {
    const server = await startServer(tempConfig(), { log: silentLogger, seed: null });
    cleanups.push(() => server.close());
    const res = await fetch(`${server.url}/api/collections/00000000-0000-7000-8000-000000000000/export/everything.zip`);
    expect([401, 403, 503]).toContain(res.status);
  });
});
