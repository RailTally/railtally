import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as schema from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStore } from '../src/files/store.ts';
import { body, json, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

async function twoCollections() {
  const files = new FileStore(mkdtempSync(join(tmpdir(), 'railtally-files-')));
  const t = await ownerApp({ files });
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
  const importZip = (collectionId: string, zip: Uint8Array, again = false) => {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(zip)], 'railtally-items.zip'));
    if (again) form.set('again', 'true');
    return t.app.request(`/api/collections/${collectionId}/items/transfer-import`, {
      method: 'POST',
      headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
      body: form,
    });
  };
  return { ...t, files, club, sendTo, importZip };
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

  it('asks before importing the same items file twice (W12, Codex review of W3)', async () => {
    const t = await twoCollections();
    const car = await body(t.send('POST', '/items', { category: 'rolling_stock', name: 'Boxcar', status: 'owned' }));
    const exported = await t.send('POST', '/items/transfer-export', { itemIds: [car.id], mode: 'copy' });
    const file = new Uint8Array(await exported.arrayBuffer());
    expect((await t.importZip(t.club.id, file)).status).toBe(201);
    const repeat = await t.importZip(t.club.id, file);
    expect(repeat.status).toBe(409);
    expect(await body(repeat)).toMatchObject({ error: 'already_imported', importedAt: expect.any(Number) });
    const count = async () => (await body(t.sendTo(t.club.id, 'GET', '/items?view=summary'))).items.length;
    expect(await count()).toBe(1);
    // Asked again on purpose: it goes in, and another collection can take it as usual.
    expect((await t.importZip(t.club.id, file, true)).status).toBe(201);
    expect(await count()).toBe(2);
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

  it('a give-away sent again with the same request id gets the same file, given away once', async () => {
    const files = new FileStore(mkdtempSync(join(tmpdir(), 'railtally-files-')));
    const tempDir = mkdtempSync(join(tmpdir(), 'railtally-scratch-'));
    const t = await ownerApp({ files, tempDir });
    const car = await body(t.send('POST', '/items', { category: 'rolling_stock', name: 'Hopper', status: 'owned' }));
    const requestId = '0190a0b0-0000-7000-8000-00000000abcd';
    const request = { itemIds: [car.id], mode: 'give_away', toName: 'the club', requestId };
    const first = await t.send('POST', '/items/transfer-export', request);
    expect(first.status).toBe(200);
    const firstZip = new Uint8Array(await first.arrayBuffer());
    const kept = join(tempDir, 'give-away', t.collectionId, `${requestId}.zip`);
    expect(existsSync(kept)).toBe(true);

    // The reply was lost; the browser sends the same request again.
    const again = await t.send('POST', '/items/transfer-export', request);
    expect(again.status).toBe(200);
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(firstZip);
    const history = t.db.select().from(schema.itemEvents).where(eq(schema.itemEvents.itemId, car.id)).all();
    expect(history.filter((e) => e.toStatus === 'given_away')).toHaveLength(1);

    // Without the id (or with another one) it's a new give-away, refused: already given away.
    expect((await t.send('POST', '/items/transfer-export', { ...request, requestId: undefined })).status).toBe(400);
    // Another collection can't fetch it with the same id.
    const other = t.db
      .insert(schema.collections)
      .values({ name: 'Other', baseCurrency: 'USD', createdBy: t.userId })
      .returning()
      .get();
    t.db.insert(schema.memberships).values({ collectionId: other.id, userId: t.userId, role: 'owner' }).run();
    const fromOther = await t.app.request(`/api/collections/${other.id}/items/transfer-export`, {
      method: 'POST',
      headers: { cookie: t.cookie, origin: 'http://localhost:8080', 'content-type': 'application/json' },
      body: JSON.stringify({ ...request, itemIds: [] }),
    });
    expect(new Uint8Array(await fromOther.arrayBuffer())).not.toEqual(firstZip);

    // Once the browser has it, the kept copy goes.
    expect((await t.send('DELETE', `/items/transfer-export/${requestId}`)).status).toBe(204);
    expect(existsSync(kept)).toBe(false);
  });

  it('a retry that overlaps the first give-away shares its result; a stop before marking is finished', async () => {
    const files = new FileStore(mkdtempSync(join(tmpdir(), 'railtally-files-')));
    const tempDir = mkdtempSync(join(tmpdir(), 'railtally-scratch-'));
    const t = await ownerApp({ files, tempDir });
    const car = await body(t.send('POST', '/items', { category: 'rolling_stock', name: 'Gondola', status: 'owned' }));
    const request = { itemIds: [car.id], mode: 'give_away', requestId: '0190a0b0-0000-7000-8000-00000000beef' };
    const [a, b] = await Promise.all([
      t.send('POST', '/items/transfer-export', request),
      t.send('POST', '/items/transfer-export', request),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(new Uint8Array(await a.arrayBuffer())).toEqual(new Uint8Array(await b.arrayBuffer()));
    const given = t.db.select().from(schema.itemEvents).where(eq(schema.itemEvents.itemId, car.id)).all();
    expect(given.filter((e) => e.toStatus === 'given_away')).toHaveLength(1);

    // The server stopped after publishing the file but before marking the items: the retry
    // finishes the give-away and hands the file over.
    const van = await body(t.send('POST', '/items', { category: 'rolling_stock', name: 'Caboose', status: 'owned' }));
    const requestId = '0190a0b0-0000-7000-8000-00000000cafe';
    const kept = join(tempDir, 'give-away', t.collectionId, `${requestId}.zip`);
    mkdirSync(join(tempDir, 'give-away', t.collectionId), { recursive: true });
    writeFileSync(kept, zipSync({ 'package.json': strToU8('{}') }));
    writeFileSync(`${kept}.json`, JSON.stringify({ given: [van.id], toName: 'the club' }));
    const finished = await t.send('POST', '/items/transfer-export', {
      itemIds: [van.id],
      mode: 'give_away',
      requestId,
    });
    expect(finished.status).toBe(200);
    expect((await body(t.send('GET', `/items/${van.id}`))).status).toBe('given_away');

    // Put back to Owned afterwards: a later retry hands the file over without giving it away again.
    t.db.update(schema.items).set({ status: 'owned' }).where(eq(schema.items.id, van.id)).run();
    const later = await t.send('POST', '/items/transfer-export', { itemIds: [van.id], mode: 'give_away', requestId });
    expect(later.status).toBe(200);
    expect((await body(t.send('GET', `/items/${van.id}`))).status).toBe('owned');
  });

  it("doesn't trust what an items file says about itself (L2 review A3)", async () => {
    const t = await twoCollections();
    const loco = await body(t.send('POST', '/items', { category: 'locomotive', name: 'GP38-2', status: 'owned' }));
    const exported = await t.send('POST', '/items/transfer-export', { itemIds: [loco.id], mode: 'copy' });
    const original = unzipSync(new Uint8Array(await exported.arrayBuffer()));
    const pkg = JSON.parse(strFromU8(original['package.json'] as Uint8Array));

    // A photo that still carries EXIF, described as an already-stripped web page.
    const withExif = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .jpeg()
      .withExif({ IFD0: { Copyright: 'home address here' } })
      .toBuffer();
    expect((await sharp(withExif).metadata()).exif).toBeDefined();
    const sha = createHash('sha256').update(withExif).digest('hex');
    pkg.files = [
      {
        sha256: sha,
        sizeBytes: 1,
        mimeType: 'text/html',
        originalFilename: 'x.html',
        widthPx: 1,
        heightPx: 1,
        hasThumbnail: false,
        metadataStripped: true,
      },
    ];
    pkg.items[0].photos = [
      { sha256: sha, tag: 'photo', caption: null, isPrimary: true, isShareable: true, sortOrder: 0 },
    ];
    const zip = (p: unknown, extra: Record<string, Uint8Array> = {}) =>
      zipSync({ 'package.json': strToU8(JSON.stringify(p)), ...extra });

    const imported = await t.importZip(t.club.id, zip(pkg, { [`files/${sha}`]: new Uint8Array(withExif) }));
    expect(imported.status).toBe(201);
    expect(await body(imported)).toMatchObject({ photos: 1 });
    const stored = t.db.select().from(schema.attachments).where(eq(schema.attachments.collectionId, t.club.id)).all();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ mimeType: 'image/jpeg', widthPx: 40, hasThumbnail: true });
    expect(stored[0]?.sha256).not.toBe(sha);
    const bytes = await t.files.read(stored[0]?.sha256 as string);
    expect((await sharp(bytes as Buffer).metadata()).exif).toBeUndefined();

    // Not JSON, the wrong shape, or a value the database refuses: 400, nothing saved.
    const before = (await body(t.sendTo(t.club.id, 'GET', '/items?view=summary'))).items.length;
    const notJson = await t.importZip(t.club.id, zipSync({ 'package.json': strToU8('{"format": "railtally-tr') }));
    expect(notJson.status).toBe(400);
    expect((await t.importZip(t.club.id, zip({ ...pkg, items: 'nope' }))).status).toBe(400);
    const badStatus = JSON.parse(JSON.stringify(pkg));
    badStatus.items[0].row.status = 'stolen_by_aliens';
    badStatus.files = [];
    badStatus.items[0].photos = [];
    expect((await t.importZip(t.club.id, zip(badStatus))).status).toBe(400);
    expect((await body(t.sendTo(t.club.id, 'GET', '/items?view=summary'))).items.length).toBe(before);
  });

  it('takes along the loads riding on a moved car, and refuses if they changed since the check', async () => {
    const t = await twoCollections();
    const car = await body(
      t.send('POST', '/items', { category: 'rolling_stock', name: 'Centerbeam', status: 'owned' }),
    );
    const load = await body(
      t.send('POST', '/items', {
        category: 'accessory',
        name: 'Lumber load',
        status: 'owned',
        mountedOnItemId: car.id,
      }),
    );
    const check = await body(t.send('POST', '/items/transfer-check', { itemIds: [car.id], mode: 'move' }));
    expect(check.loads.map((l: { id: string }) => l.id)).toEqual([load.id]);

    // Another load put on the car after the check: refused, nothing moved.
    const late = await body(
      t.send('POST', '/items', { category: 'accessory', name: 'Pipe load', status: 'owned', mountedOnItemId: car.id }),
    );
    const stale = await t.send('POST', '/items/transfer', {
      targetCollectionId: t.club.id,
      itemIds: [car.id],
      mode: 'move',
      withLoads: true,
      loadIds: [load.id],
    });
    expect(stale.status).toBe(409);
    expect((await body(t.send('GET', `/items/${car.id}`))).deletedAt).toBeNull();

    const moved = await t.send('POST', '/items/transfer', {
      targetCollectionId: t.club.id,
      itemIds: [car.id],
      mode: 'move',
      withLoads: true,
      loadIds: [load.id, late.id],
    });
    expect(moved.status).toBe(200);
    const clubItems = (await body(t.sendTo(t.club.id, 'GET', '/items?view=summary'))).items as {
      id: string;
      displayName: string;
    }[];
    expect(clubItems.map((i) => i.displayName).sort()).toEqual(['Centerbeam', 'Lumber load', 'Pipe load']);
    const clubCar = clubItems.find((i) => i.displayName === 'Centerbeam');
    const clubLoad = await body(
      t.sendTo(t.club.id, 'GET', `/items/${clubItems.find((i) => i.displayName === 'Lumber load')?.id}`),
    );
    expect(clubLoad.mountedOnItemId).toBe(clubCar?.id);
  });

  it('refuses a give-away file with 409 when the loads changed, with or without a request id', async () => {
    const t = await twoCollections();
    const car = await body(t.send('POST', '/items', { category: 'rolling_stock', name: 'Flat', status: 'owned' }));
    await body(
      t.send('POST', '/items', { category: 'accessory', name: 'Pipe load', status: 'owned', mountedOnItemId: car.id }),
    );
    for (const requestId of [undefined, '0190a0b0-0000-7000-8000-000000000001']) {
      const res = await t.send('POST', '/items/transfer-export', {
        itemIds: [car.id],
        mode: 'give_away',
        withLoads: true,
        loadIds: [],
        ...(requestId ? { requestId } : {}),
      });
      expect(res.status).toBe(409);
    }
    expect((await body(t.send('GET', `/items/${car.id}`))).status).toBe('owned');
  });

  it('a stopped give-away is not finished when the loads on its cars changed since', async () => {
    const files = new FileStore(mkdtempSync(join(tmpdir(), 'railtally-files-')));
    const tempDir = mkdtempSync(join(tmpdir(), 'railtally-scratch-'));
    const t = await ownerApp({ files, tempDir });
    const car = await body(t.send('POST', '/items', { category: 'rolling_stock', name: 'Flat', status: 'owned' }));
    const requestId = '0190a0b0-0000-7000-8000-00000000f1a7';
    const kept = join(tempDir, 'give-away', t.collectionId, `${requestId}.zip`);
    mkdirSync(join(tempDir, 'give-away', t.collectionId), { recursive: true });
    writeFileSync(kept, zipSync({ 'package.json': strToU8('{}') }));
    // Made when nothing rode on the car.
    writeFileSync(`${kept}.json`, JSON.stringify({ given: [car.id], toName: 'the club', picked: [car.id], loads: [] }));
    await body(
      t.send('POST', '/items', { category: 'accessory', name: 'Pipe load', status: 'owned', mountedOnItemId: car.id }),
    );
    const res = await t.send('POST', '/items/transfer-export', { itemIds: [car.id], mode: 'give_away', requestId });
    expect(res.status).toBe(409);
    expect((await body(t.send('GET', `/items/${car.id}`))).status).toBe('owned');
    expect(existsSync(kept)).toBe(false);
  });

  it('the Sell note lookup takes ids in the body and refuses a body without them', async () => {
    const t = await twoCollections();
    const car = await body(t.send('POST', '/items', { category: 'rolling_stock', name: 'Flat', status: 'owned' }));
    const load = await body(
      t.send('POST', '/items', { category: 'accessory', name: 'Pipe load', status: 'owned', mountedOnItemId: car.id }),
    );
    const many = [
      car.id,
      ...Array.from({ length: 499 }, (_, i) => `0190a0b0-0000-7000-8000-${String(i).padStart(12, '0')}`),
    ];
    const res = await body(t.send('POST', '/items/loads-going-along', { itemIds: many }));
    expect(res.loads.map((l: { id: string }) => l.id)).toEqual([load.id]);
    expect((await t.send('POST', '/items/loads-going-along', null)).status).toBe(400);
    expect((await t.send('POST', '/items/loads-going-along', {})).status).toBe(400);
  });
});
