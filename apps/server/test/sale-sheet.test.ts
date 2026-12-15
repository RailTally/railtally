// Sale sheet (FS2): the For sale tab as a PDF with photos, or as text to paste.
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
  const upload = async (targetId: string, file: File, tag?: string) => {
    const form = new FormData();
    if (tag) form.set('tag', tag);
    form.set('file', file);
    form.set('target', 'item');
    form.set('targetId', targetId);
    return body(fetch(`${server.url}${c}/attachments`, { method: 'POST', headers: { cookie, origin }, body: form }));
  };
  return { call, upload };
}

describe('sale sheet', () => {
  it('lists only items for sale, as text and as a PDF with photos', async () => {
    const t = await running();
    const loco = await body(
      t.call('POST', '/items', {
        category: 'locomotive',
        name: 'SD40-2',
        status: 'owned',
        conditionGrade: 9,
        forSale: true,
        askingPrice: { amountMinor: 7500, currency: 'USD' },
        saleNote: 'Runs smoothly on DC.',
      }),
    );
    await body(
      t.call('POST', '/items', {
        category: 'rolling_stock',
        name: 'Boxcar',
        status: 'owned',
        forSale: true,
      }),
    );
    await body(t.call('POST', '/items', { category: 'rolling_stock', name: 'Kept hopper', status: 'owned' }));
    const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#2e5e47' } })
      .jpeg()
      .toBuffer();
    await t.upload(loco.id, new File([new Uint8Array(photo)], 'front.jpg'));

    const text = await (
      await t.call('GET', '/export/sale-sheet.txt?title=Club%20sale&contact=Call%20me%20at%20the%20show')
    ).text();
    expect(text).toContain('Club sale');
    expect(text).toContain('SD40-2');
    expect(text).toContain('$75.00');
    expect(text).toContain('Runs smoothly on DC.');
    expect(text).toContain('Boxcar');
    expect(text).toContain('Make an offer');
    expect(text).not.toContain('Kept hopper');
    expect(text.trimEnd().endsWith('Call me at the show')).toBe(true);

    const onlyLocos = await (await t.call('GET', '/export/sale-sheet.txt?category=locomotive')).text();
    expect(onlyLocos).toContain('SD40-2');
    expect(onlyLocos).not.toContain('Boxcar');

    const pdf = await t.call('GET', '/export/sale-sheet.pdf?paper=a4');
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(pdf.headers.get('content-disposition')).toMatch(/railtally-for-sale-\d{4}-\d{2}-\d{2}\.pdf/);
    const bytes = new Uint8Array(await pdf.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    // The photo is embedded as an image.
    expect(new TextDecoder('latin1').decode(bytes)).toContain('/Subtype /Image');

    expect((await t.call('GET', '/export/sale-sheet.txt?category=spaceship')).status).toBe(400);
  });

  it('puts only pictures tagged as photos on the sheet, never a receipt or other file', async () => {
    const t = await running();
    const car = await body(
      t.call('POST', '/items', { category: 'rolling_stock', name: 'Tank car', status: 'owned', forSale: true }),
    );
    const picture = async (background: string) =>
      new Uint8Array(
        await sharp({ create: { width: 40, height: 30, channels: 3, background } })
          .jpeg()
          .toBuffer(),
      );
    // A shipping label filed as "other", a receipt and a manual page: none of them is a photo.
    await t.upload(car.id, new File([await picture('#ffffff')], 'label.jpg'), 'other');
    await t.upload(car.id, new File([await picture('#eeeeee')], 'receipt.jpg'), 'invoice');
    await t.upload(car.id, new File([await picture('#dddddd')], 'manual.jpg'), 'manual');
    const bytes = new Uint8Array(await (await t.call('GET', '/export/sale-sheet.pdf')).arrayBuffer());
    expect(new TextDecoder('latin1').decode(bytes)).not.toContain('/Subtype /Image');
  });
});
