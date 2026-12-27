import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { folderNames, writeEverythingZip } from '../src/collection-export.ts';
import { FileStore } from '../src/files/store.ts';
import { silentLogger } from '../src/logger.ts';
import { endStream } from '../src/routes/exports.ts';
import { startServer } from '../src/server.ts';
import { body, cleanups, runCleanups, tempConfig } from './helpers.ts';

afterEach(runCleanups);

async function running() {
  const config = tempConfig();
  const server = await startServer(config, { log: silentLogger, seed: null });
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
  return {
    call,
    upload,
    db: server.db,
    collectionId: collection.id as string,
    files: new FileStore(config.attachmentsDir),
  };
}

const csvRows = (csv: string) => csv.trim().split('\r\n');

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
    await t.call('POST', '/service/records', {
      itemIds: [loco.id],
      label: 'Oiled the gearbox',
      doneOn: '2026-11-02',
      note: 'Two drops',
    });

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
        'service-records.csv',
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
    // Services you recorded come along, with the item they were done on.
    const services = read('service-records.csv').trim().split('\r\n');
    expect(services).toHaveLength(2);
    expect(services[1]).toContain('GP38-2 “Geep”,2026-11-02,Oiled the gearbox,self,Two drops,,');
    expect(services[1]).toContain(loco.id);
    expect(read('README.txt')).toContain('items.csv');
    expect(read('README.txt')).toContain('service-records.csv');
    expect(read('README.txt')).not.toContain('{{');
  });

  it('lists only what existed when the download started, even if an edit lands part-way', async () => {
    const t = await running();
    const loco = await body(t.call('POST', '/items', { category: 'locomotive', name: 'Geep', status: 'owned' }));
    const jpeg = new Uint8Array(
      await sharp({ create: { width: 20, height: 20, channels: 3, background: '#2e5e47' } })
        .jpeg()
        .toBuffer(),
    );
    await t.upload('item', loco.id, new File([jpeg], 'front.jpg'));
    const db = t.db();
    if (!db) throw new Error('no database');
    const chunks: Uint8Array[] = [];
    let edited = false;
    await writeEverythingZip(
      db,
      t.collectionId,
      t.files,
      async (bytes) => {
        chunks.push(bytes);
        // A slow download: another member adds an item with a receipt after the first bytes.
        if (!edited) {
          edited = true;
          const late = await body(
            t.call('POST', '/items', { category: 'structure', name: 'Late shed', status: 'owned' }),
          );
          const pdf = new TextEncoder().encode('%PDF-1.4 late receipt');
          await t.upload('item', late.id, new File([pdf], 'late.pdf', { type: 'application/pdf' }), 'invoice');
        }
      },
      { today: '2026-12-15' },
    );
    expect(edited).toBe(true);
    const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) {
      all.set(c, at);
      at += c.length;
    }
    const zip = unzipSync(all);
    const read = (name: string) => new TextDecoder().decode(zip[name]);
    expect(read('items.csv')).not.toContain('Late shed');
    expect(read('files.csv')).not.toContain('Late shed');
    expect(Object.keys(zip).some((n) => n.includes('late'))).toBe(false);
    expect(read('files.csv')).toContain(loco.id);
  });

  it('shows order-line costs before and after refunds', async () => {
    const t = await running();
    const car = await body(t.call('POST', '/items', { category: 'rolling_stock', name: 'Boxcar', status: 'owned' }));
    const order = await body(
      t.call('POST', '/orders', {
        orderedOn: '2026-10-01',
        currency: 'USD',
        totalMinor: 10_000,
        lines: [{ kind: 'item', itemId: car.id, unitPriceMinor: 10_000 }],
      }),
    );
    await body(
      t.call('POST', `/orders/${order.id}/payments`, { kind: 'payment', paidOn: '2026-10-01', amountMinor: 10_000 }),
    );
    await body(
      t.call('POST', `/orders/${order.id}/payments`, { kind: 'refund', paidOn: '2026-10-09', amountMinor: 4000 }),
    );
    const res = await t.call('GET', '/export/everything.zip');
    const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const lines = csvRows(new TextDecoder().decode(zip['order-lines.csv']));
    expect(lines[0]).toContain(
      'before refunds",Refunds,Cost after refunds,Sale proceeds after fees and refunds,Currency',
    );
    expect(lines[1]).toContain('100.00,40.00,60.00,,USD');
  });

  it("leaves a sale line's cost columns empty and gives its proceeds instead", async () => {
    const t = await running();
    const car = await body(t.call('POST', '/items', { category: 'rolling_stock', name: 'Boxcar', status: 'owned' }));
    await body(
      t.call('POST', '/orders/sales', {
        orderedOn: '2026-11-01',
        lines: [{ itemId: car.id, priceMinor: 5000 }],
        feesMinor: 500,
      }),
    );
    const res = await t.call('GET', '/export/everything.zip');
    const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const lines = csvRows(new TextDecoder().decode(zip['order-lines.csv']));
    // Unit price, line total, no cost, no refunds, no cost after refunds, proceeds after the fee.
    expect(lines[1]).toContain('50.00,50.00,,0.00,,45.00,USD');
  });

  it('never gives two records the same folder, even when the ends of their IDs match', () => {
    const folder = folderNames();
    const a = '0193a1b2-0000-7000-8000-0000deadbeef';
    const b = '0193a1b2-1111-7000-8000-1111deadbeef';
    expect(folder('Geep', a)).toBe('Geep (deadbeef)');
    expect(folder('Geep', a)).toBe('Geep (deadbeef)');
    // Same name, same last eight characters, different record: the whole ID.
    expect(folder('GEEP', b)).toBe('GEEP (0193a1b21111700080001111deadbeef)');
    expect(folder('Geep', b)).toBe('Geep (0193a1b21111700080001111deadbeef)');
    expect(folder('Shed', b)).toBe('Shed (deadbeef)');
  });

  it('refuses a request without a sign-in', async () => {
    const server = await startServer(tempConfig(), { log: silentLogger, seed: null });
    cleanups.push(() => server.close());
    const res = await fetch(`${server.url}/api/collections/00000000-0000-7000-8000-000000000000/export/everything.zip`);
    expect([401, 403, 503]).toContain(res.status);
  });
});

describe('a cancelled download (Antigravity X14)', () => {
  it('ends quietly however the stream ends, so nothing rejects unhandled', async () => {
    for (const work of [Promise.resolve(), Promise.reject(new Error('disk'))]) {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const writer = writable.getWriter();
      await readable.cancel();
      await expect(endStream(work, writer)).resolves.toBeUndefined();
    }
  });

  it('leaves the server running when the browser stops reading part-way', async () => {
    const t = await running();
    await body(t.call('POST', '/items', { category: 'rolling_stock', name: 'Boxcar', status: 'owned' }));
    const res = await t.call('GET', '/export/everything.zip');
    const reader = res.body?.getReader();
    await reader?.read();
    await reader?.cancel();
    await new Promise((r) => setTimeout(r, 50));
    expect((await t.call('GET', '/items')).status).toBe(200);
  });
});
