// Printed lists (PL1): the items list as a pocket list or a full table PDF.
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../src/logger.ts';
import { roadHeadingSpace } from '../src/print-list-export.ts';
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
  const upload = async (targetId: string, file: File) => {
    const form = new FormData();
    form.set('file', file);
    form.set('target', 'item');
    form.set('targetId', targetId);
    return body(fetch(`${server.url}${c}/attachments`, { method: 'POST', headers: { cookie, origin }, body: form }));
  };
  return { call, upload, post: (path: string, payload: unknown) => call('POST', path, payload) };
}

describe('printed lists', () => {
  it('prints a pocket list and a full table with photos', async () => {
    const t = await running();
    const road = await body(t.call('POST', '/reference/road_name', { name: 'Burlington Northern', kind: 'class1' }));
    const loco = await body(
      t.call('POST', '/items', {
        category: 'locomotive',
        name: 'SD40-2',
        status: 'owned',
        currentRoadNameId: road.id,
        currentRoadNumber: '6789',
      }),
    );
    for (let i = 0; i < 150; i++)
      await body(
        t.call('POST', '/items', {
          category: 'rolling_stock',
          name: `Covered hopper ${i}`,
          status: i % 10 === 0 ? 'wishlist' : 'owned',
          currentRoadNameId: i % 3 ? road.id : null,
          currentRoadNumber: String(400000 + i),
        }),
      );
    const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#2e5e47' } })
      .jpeg()
      .toBuffer();
    await t.upload(loco.id, new File([new Uint8Array(photo)], 'front.jpg'));

    const pocket = await t.post('/export/print-list.pdf', { title: 'Show list' });
    expect(pocket.status).toBe(200);
    expect(pocket.headers.get('content-type')).toBe('application/pdf');
    expect(pocket.headers.get('content-disposition')).toMatch(/railtally-list-\d{4}-\d{2}-\d{2}\.pdf/);
    const pocketBytes = new Uint8Array(await pocket.arrayBuffer());
    expect(new TextDecoder().decode(pocketBytes.slice(0, 5))).toBe('%PDF-');

    const table = await t.post('/export/print-list.pdf', {
      layout: 'table',
      photos: true,
      prices: true,
      paper: 'a4',
      statuses: ['owned'],
      columns: ['road', 'displayName', 'manufacturerName', 'status'],
    });
    expect(table.status).toBe(200);
    const tableBytes = new Uint8Array(await table.arrayBuffer());
    expect(new TextDecoder('latin1').decode(tableBytes)).toContain('/Subtype /Image');

    expect((await t.post('/export/print-list.pdf', { layout: 'poster' })).status).toBe(400);
  }, 30_000);

  it('prints series checklists, one series or all', async () => {
    const t = await running();
    const series = await body(t.post('/reference/series', { name: 'Presidential series' }));
    const lines = Array.from({ length: 46 }, (_, i) => `${i + 1} President ${i + 1}`).join('\n');
    await body(t.post(`/series/${series.id}/entries/paste`, { text: lines }));
    await body(t.post(`/series/${series.id}/entries/paste`, { text: 'Convention car', kind: 'special' }));
    await body(t.post('/reference/series', { name: 'State quarters' }));

    const one = await t.call('GET', `/export/series-checklists.pdf?seriesId=${series.id}`);
    expect(one.status).toBe(200);
    expect(one.headers.get('content-disposition')).toMatch(/railtally-series-\d{4}-\d{2}-\d{2}\.pdf/);
    expect(new TextDecoder().decode(new Uint8Array(await one.arrayBuffer()).slice(0, 5))).toBe('%PDF-');

    const all = await t.call('GET', '/export/series-checklists.pdf');
    expect(all.status).toBe(200);

    expect((await t.call('GET', '/export/series-checklists.pdf?seriesId=01JUNKJUNKJUNKJUNKJUNKJUNK')).status).toBe(404);
  });
});

describe('pocket list layout', () => {
  it("keeps room for a road heading's gap, line, rule and first row together (X24)", () => {
    const lineH = 9.5;
    // Gap 3 + heading line and rule (lineH + 1) + one row (lineH): 23 pt, more than the 22.8 kept before.
    expect(roadHeadingSpace(true, lineH)).toBe(23);
    expect(roadHeadingSpace(false, lineH)).toBe(20);
  });
});
