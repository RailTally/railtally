// Photos people send of their own models (docs/community-catalog.md §6.9; the maintainer, 2026-12-19).

import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { createCatalogApp } from '../src/app.ts';
import { BUNDLED_SEED_DIR } from '../src/config.ts';
import { openCatalog } from '../src/db.ts';
import {
  decidePhoto,
  MAX_PER_KEY_PER_DAY,
  MAX_PER_PRODUCT,
  pendingPhotoCount,
  photoPath,
  photoQueue,
  publicPhotos,
  uploadPhoto,
} from '../src/photos.ts';
import { loadReferences } from '../src/references.ts';
import { pendingCount, setKeyTrusted } from '../src/review.ts';
import { authenticateKey, createSubmitterKey, submitBatch } from '../src/submissions.ts';
import { approveTrustedSend } from '../src/trusted.ts';

const refs = loadReferences(BUNDLED_SEED_DIR);
let n = 0;

/** A JPEG that carries GPS-style EXIF, a camera comment and a unique colour (so each is a new file). */
async function jpeg(w = 3000, h = 2000): Promise<Buffer> {
  const c = ++n;
  return sharp({ create: { width: w, height: h, channels: 3, background: { r: c % 255, g: (c * 7) % 255, b: 90 } } })
    .withExif({ IFD0: { Copyright: 'secret-camera-owner' }, IFD3: { GPSLatitudeRef: 'N' } })
    .jpeg()
    .toBuffer();
}

function setup(credit = false) {
  const db = openCatalog(':memory:');
  const made = createSubmitterKey(db, {
    displayName: `Sam${++n}`,
    agreeCc0: true,
    ...(credit ? { credit: true, agreePublic: true } : {}),
  });
  if (!made.ok) throw new Error(made.message);
  const key = authenticateKey(db, `Bearer ${made.key}`);
  if (!key) throw new Error('no key');
  setKeyTrusted(db, key.id, true, 'maint');
  const sent = submitBatch(db, refs, key.id, {
    sendId: `send-${String(++n).padStart(6, '0')}`,
    items: [
      {
        kind: 'create',
        ref: 'a',
        facts: {
          category: 'rolling_stock',
          manufacturerKey: 'mfr:atlas',
          catalogNumber: `5000${n}`,
          name: 'Covered hopper',
          scaleKey: 'scale:n',
          roadNameKey: 'road:cn',
          roadNumber: '1001',
        },
      },
    ],
  });
  if (!sent.ok) throw new Error(JSON.stringify(sent.problems));
  approveTrustedSend(db, refs, key.id, sent.batchId);
  const productId = (db.prepare("SELECT id FROM products WHERE status = 'published'").get() as { id: string }).id;
  const dir = mkdtempSync(join(tmpdir(), 'rt-photos-'));
  return { db, key, productId, dir, token: made.key };
}

const send = (s: ReturnType<typeof setup>, bytes: Uint8Array, sendId = `p-${++n}`, consent = true) =>
  uploadPhoto(s.db, s.dir, { keyId: s.key.id, productId: s.productId, sendId, consent, bytes });

describe('sending a photo', () => {
  it('re-encodes it without EXIF/GPS, caps the size, and waits for review', async () => {
    const s = setup();
    const r = await send(s, await jpeg());
    expect(r).toMatchObject({ ok: true, status: 'pending' });
    const row = s.db.prepare('SELECT * FROM product_photos').get() as { sha256: string; width: number; height: number };
    expect(Math.max(row.width, row.height)).toBe(1600);
    const stored = await sharp(photoPath(s.dir, row.sha256)).metadata();
    expect(stored.format).toBe('webp');
    expect(stored.exif).toBeUndefined();
    const small = await sharp(photoPath(s.dir, row.sha256, true)).metadata();
    expect(small.exif).toBeUndefined();
    expect(small.icc).toBeUndefined();
    expect(existsSync(photoPath(s.dir, row.sha256, true))).toBe(true);
    expect(publicPhotos(s.db, s.productId)).toEqual([]);
    expect(pendingPhotoCount(s.db).pending).toBe(1);
    expect(pendingCount(s.db).pending).toBe(1);
  });

  it('needs the CC0 agreement and refuses anything that is not a picture', async () => {
    const s = setup();
    expect(await send(s, await jpeg(), 'a', false)).toMatchObject({ ok: false, code: 'consent_needed' });
    expect(await send(s, Buffer.from('%PDF-1.4 receipt'))).toMatchObject({ ok: false, code: 'not_a_photo' });
    // Starts like a JPEG but isn't one.
    expect(await send(s, Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]))).toMatchObject({ ok: false, code: 'not_a_photo' });
    expect(await send(s, new Uint8Array(9 * 1024 * 1024))).toMatchObject({ ok: false, code: 'too_large' });
  });

  it('answers a repeated send the same and refuses the same file twice', async () => {
    const s = setup();
    const pic = await jpeg(800, 600);
    const first = await send(s, pic, 'same-id');
    const again = await send(s, pic, 'same-id');
    expect(again).toMatchObject({ ok: true, replayed: true });
    expect((first as { id: string }).id).toBe((again as { id: string }).id);
    expect(await send(s, pic, 'other-id')).toMatchObject({ ok: false, code: 'already_sent' });
    expect(s.db.prepare('SELECT count(*) AS n FROM product_photos').get()).toEqual({ n: 1 });
  });

  it('limits photos per product and per key per day', async () => {
    const s = setup();
    for (let i = 0; i < MAX_PER_PRODUCT; i++) expect(await send(s, await jpeg(300, 200))).toMatchObject({ ok: true });
    expect(await send(s, await jpeg(300, 200))).toMatchObject({ ok: false, code: 'too_many_for_product' });
    expect(MAX_PER_KEY_PER_DAY).toBeGreaterThan(MAX_PER_PRODUCT);
  });

  it('refuses when the photos folder is full', async () => {
    const s = setup();
    const r = await uploadPhoto(s.db, s.dir, {
      keyId: s.key.id,
      productId: s.productId,
      sendId: 'x',
      consent: true,
      bytes: await jpeg(300, 200),
      maxStoreBytes: 0,
    });
    expect(r).toMatchObject({ ok: false, code: 'store_full' });
  });
});

describe('uploads that overlap', () => {
  it('never lets simultaneous uploads go past the per-product limit', async () => {
    const s = setup();
    const pics = await Promise.all(Array.from({ length: MAX_PER_PRODUCT + 4 }, () => jpeg(300, 200)));
    const results = await Promise.all(pics.map((b, i) => send(s, b, `race-${i}`)));
    expect(results.filter((r) => r.ok)).toHaveLength(MAX_PER_PRODUCT);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.code === 'too_many_for_product')).toBe(true);
    expect(s.db.prepare('SELECT count(*) AS n FROM product_photos').get()).toEqual({ n: MAX_PER_PRODUCT });
  });

  it('answers the same send arriving twice at once with one photo, and keeps no stray file', async () => {
    const s = setup();
    const pic = await jpeg(300, 200);
    const [a, b] = await Promise.all([send(s, pic, 'twin'), send(s, pic, 'twin')]);
    // Whichever finishes decoding first is the send; the other is told the same answer.
    expect([a, b].map((r) => r.ok && r.replayed).sort()).toEqual([false, true]);
    expect(a.ok && b.ok && a.id === b.id).toBe(true);
    expect(s.db.prepare('SELECT count(*) AS n FROM product_photos').get()).toEqual({ n: 1 });
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [e.name]));
    expect(files(s.dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(files(s.dir)).toHaveLength(2);
  });

  it('takes the row back when its files cannot be written', async () => {
    const s = setup();
    const notAFolder = join(s.dir, 'file');
    writeFileSync(notAFolder, 'x');
    await expect(
      uploadPhoto(s.db, join(notAFolder, 'photos'), {
        keyId: s.key.id,
        productId: s.productId,
        sendId: 'broken',
        consent: true,
        bytes: await jpeg(300, 200),
      }),
    ).rejects.toThrow();
    expect(s.db.prepare('SELECT count(*) AS n FROM product_photos').get()).toEqual({ n: 0 });
  });
});

describe('review, display and removal', () => {
  it('lists every approved photo, a page at a time', async () => {
    const s = setup();
    for (let i = 0; i < MAX_PER_PRODUCT; i++) {
      const r = await send(s, await jpeg(300, 200));
      if (!r.ok) throw new Error(r.message);
      decidePhoto(s.db, s.dir, r.id, 'approve', 'maint', '', 1000 + i);
    }
    expect(photoQueue(s.db, 'approved', 4, 0)).toHaveLength(4);
    expect(photoQueue(s.db, 'approved', 4, 4)).toHaveLength(MAX_PER_PRODUCT - 4);
  });

  it('shows a photo only after approval, credited as the sender chose', async () => {
    const named = setup(true);
    const r = await send(named, await jpeg(400, 300));
    if (!r.ok) throw new Error(r.message);
    expect(decidePhoto(named.db, named.dir, r.id, 'approve', 'maint', '')).toEqual({ ok: true });
    const shown = publicPhotos(named.db, named.productId);
    expect(shown).toHaveLength(1);
    expect(shown[0]?.credit).toMatch(/^Sam/);

    const anon = setup(false);
    const r2 = await send(anon, await jpeg(400, 300));
    if (!r2.ok) throw new Error(r2.message);
    decidePhoto(anon.db, anon.dir, r2.id, 'approve', 'maint', '');
    expect(publicPhotos(anon.db, anon.productId)[0]?.credit).toBeNull();
  });

  it('deletes the files of a rejected or removed photo, and a removed one can never come back', async () => {
    const s = setup();
    const pic = await jpeg(400, 300);
    const r = await send(s, pic, 'one');
    if (!r.ok) throw new Error(r.message);
    const sha = (s.db.prepare('SELECT sha256 FROM product_photos').get() as { sha256: string }).sha256;
    decidePhoto(s.db, s.dir, r.id, 'approve', 'maint', '');
    expect(decidePhoto(s.db, s.dir, r.id, 'remove', 'maint', 'not theirs')).toEqual({ ok: true });
    expect(existsSync(photoPath(s.dir, sha))).toBe(false);
    expect(publicPhotos(s.db, s.productId)).toEqual([]);
    expect(await send(s, pic, 'two')).toMatchObject({ ok: false, code: 'already_sent' });
    expect(decidePhoto(s.db, s.dir, r.id, 'approve', 'maint', '')).toMatchObject({ ok: false });
  });

  it('a rejected photo may be sent again', async () => {
    const s = setup();
    const pic = await jpeg(400, 300);
    const r = await send(s, pic, 'one');
    if (!r.ok) throw new Error(r.message);
    decidePhoto(s.db, s.dir, r.id, 'reject', 'maint', 'blurry');
    expect(await send(s, pic, 'two')).toMatchObject({ ok: true });
  });
});

describe('the web service', () => {
  it('takes a photo with the key, serves it only once approved, and lists it in the product answer', async () => {
    const s = setup();
    const app = createCatalogApp({
      db: () => s.db,
      refs,
      exportsDir: s.dir,
      photosDir: s.dir,
      clientAddress: () => 'test',
      ratePerMinute: 1000,
      publicUrl: 'https://catalog.example',
    } as unknown as Parameters<typeof createCatalogApp>[0]);
    const body = await jpeg(500, 400);
    const post = (headers: Record<string, string>) =>
      app.request(`/api/v1/products/${s.productId}/photos`, {
        method: 'POST',
        headers: { authorization: `Bearer ${s.token}`, 'content-type': 'image/jpeg', ...headers },
        body: new Uint8Array(body),
      });
    expect((await post({ 'x-send-id': 'a' })).status).toBe(422); // no consent
    const ok = await post({ 'x-send-id': 'a', 'x-photo-consent': 'cc0' });
    expect(ok.status).toBe(201);
    const { id } = (await ok.json()) as { id: string };
    const sha = (s.db.prepare('SELECT sha256 FROM product_photos').get() as { sha256: string }).sha256;
    expect((await app.request(`/photos/${sha}.webp`)).status).toBe(404);
    decidePhoto(s.db, s.dir, id, 'approve', 'maint', '');
    const file = await app.request(`/photos/${sha}.webp`);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('image/webp');
    expect((await app.request(`/photos/thumbs/${sha}.webp`)).status).toBe(200);
    const product = (await (await app.request(`/api/v1/products/${s.productId}`)).json()) as {
      photos: { url: string }[];
    };
    expect(product.photos).toHaveLength(1);
    expect(JSON.stringify(product.photos)).not.toMatch(/Sam/);
    const page = await (await app.request(`/products/${s.productId}`)).text();
    expect(page).toContain(`/photos/thumbs/${sha}.webp`);
    expect(page).toContain('conduct@railtally.com');
  });
});
