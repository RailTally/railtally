import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as schema from '@railtally/db/schema';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStore } from '../src/files/store.ts';
import { body, json, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

async function twoCollections() {
  const t = await ownerApp({ files: new FileStore(mkdtempSync(join(tmpdir(), 'railtally-files-'))) });
  const club = t.db
    .insert(schema.collections)
    .values({ name: 'Club Layout', baseCurrency: 'USD', createdBy: t.userId })
    .returning()
    .get();
  t.db.insert(schema.memberships).values({ collectionId: club.id, userId: t.userId, role: 'editor' }).run();
  const sendTo = (collectionId: string, method: string, path: string, payload?: unknown) =>
    t.app.request(`/api/collections/${collectionId}${path}`, {
      method,
      headers: {
        cookie: t.cookie,
        origin: 'http://localhost:8080',
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  return { ...t, club, sendTo };
}

describe('transfer routes', () => {
  it('moves items to another collection you can edit, never with a token', async () => {
    const t = await twoCollections();
    const car = await body(t.send('POST', '/items', { category: 'rolling_stock', name: 'Boxcar', status: 'owned' }));

    const token = (
      await body(
        t.app.request(
          '/api/tokens',
          json({ name: 'full', scope: 'write', collectionId: t.collectionId }, { cookie: t.cookie }),
        ),
      )
    ).token;
    const viaToken = await t.send(
      'POST',
      '/items/transfer',
      { targetCollectionId: t.club.id, itemIds: [car.id], mode: 'move' },
      { authorization: `Bearer ${token}` },
    );
    expect(viaToken.status).toBe(403);

    const moved = await t.send('POST', '/items/transfer', {
      targetCollectionId: t.club.id,
      itemIds: [car.id],
      mode: 'move',
    });
    expect(moved.status).toBe(200);
    const clubItems = await body(t.sendTo(t.club.id, 'GET', '/items?view=summary'));
    expect(clubItems.items.map((i: { displayName: string }) => i.displayName)).toEqual(['Boxcar']);
    expect((await body(t.send('GET', '/items?view=summary'))).items).toEqual([]);

    // A collection you aren't in is "not found".
    expect(
      (await t.send('POST', '/items/transfer', { targetCollectionId: 'nope', itemIds: [car.id], mode: 'move' })).status,
    ).toBe(404);
  });

  it('exports a file with photos and imports it into another collection', async () => {
    const t = await twoCollections();
    const loco = await body(t.send('POST', '/items', { category: 'locomotive', name: 'SD40-2', status: 'owned' }));
    const jpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 46, g: 94, b: 71 } } })
      .jpeg()
      .toBuffer();
    const form = new FormData();
    form.set('file', new File([new Uint8Array(jpeg)], 'loco.jpg'));
    form.set('target', 'item');
    form.set('targetId', loco.id);
    const uploaded = await t.app.request(`/api/collections/${t.collectionId}/attachments`, {
      method: 'POST',
      headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
      body: form,
    });
    expect(uploaded.status).toBe(201);

    const exported = await t.send('POST', '/items/transfer-export', {
      itemIds: [loco.id],
      mode: 'give_away',
      toName: 'the club',
    });
    expect(exported.status).toBe(200);
    expect(exported.headers.get('content-type')).toBe('application/zip');
    const zip = new Uint8Array(await exported.arrayBuffer());
    // Give away marked the original.
    expect((await body(t.send('GET', `/items/${loco.id}`))).status).toBe('given_away');

    const importForm = new FormData();
    importForm.set('file', new File([zip], 'railtally-items.zip'));
    const imported = await t.app.request(`/api/collections/${t.club.id}/items/transfer-import`, {
      method: 'POST',
      headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
      body: importForm,
    });
    expect(imported.status).toBe(201);
    const result = await body(imported);
    expect(result).toMatchObject({ photos: 1 });
    const copy = await body(t.sendTo(t.club.id, 'GET', `/items/${result.itemIds[0]}`));
    expect(copy).toMatchObject({ status: 'owned', acquisitionType: 'gift' });
    const photos = await body(t.sendTo(t.club.id, 'GET', `/attachments?target=item&targetId=${copy.id}`));
    expect(photos.items).toHaveLength(1);
  });
});
