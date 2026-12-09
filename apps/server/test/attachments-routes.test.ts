import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { sniff } from '../src/files/images.ts';
import { FileStore } from '../src/files/store.ts';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

async function appWithFiles(maxUploadBytes?: number) {
  const dir = mkdtempSync(join(tmpdir(), 'railtally-files-'));
  const t = await ownerApp({ files: new FileStore(dir), ...(maxUploadBytes ? { maxUploadBytes } : {}) });
  const upload = (bytes: Uint8Array, name: string, fields: Record<string, string> = {}) => {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(bytes)], name));
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return t.app.request(`/api/collections/${t.collectionId}/attachments`, {
      method: 'POST',
      headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
      body: form,
    });
  };
  const get = (path: string) =>
    t.app.request(`/api/collections/${t.collectionId}${path}`, { headers: { cookie: t.cookie } });
  return { ...t, dir, upload, get, done: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A JPEG with camera and GPS metadata, like a phone photo. */
async function phonePhoto(width = 4000, height = 1000): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 46, g: 94, b: 71 } } })
    .jpeg()
    .withExif({ IFD0: { Make: 'TestPhone', Artist: 'Someone' }, IFD3: { GPSLatitudeRef: 'N', GPSLongitudeRef: 'W' } })
    .toBuffer();
}

describe('attachment routes', () => {
  it('cleans a phone photo: no metadata, capped size, thumbnail, linked as primary', async () => {
    const t = await appWithFiles();
    try {
      const original = await phonePhoto();
      expect((await sharp(original).metadata()).exif).toBeDefined();
      const item = await body(t.send('POST', '/items', { category: 'rolling_stock' }));

      const res = await t.upload(original, 'IMG_0001.JPG', { target: 'item', targetId: item.id });
      expect(res.status).toBe(201);
      const { attachment, link } = await body(res);
      expect(attachment).toMatchObject({
        mimeType: 'image/jpeg',
        widthPx: 3000,
        heightPx: 750,
        metadataStripped: true,
      });
      expect(link).toMatchObject({ isPrimary: true, tag: 'photo' });

      const file = await t.get(`/attachments/${attachment.id}/file`);
      expect(file.headers.get('content-type')).toBe('image/jpeg');
      expect(file.headers.get('content-security-policy')).toContain('sandbox');
      const stored = Buffer.from(await file.arrayBuffer());
      const meta = await sharp(stored).metadata();
      expect(meta.exif).toBeUndefined();
      expect([meta.width, meta.height]).toEqual([3000, 750]);

      const thumb = await t.get(`/attachments/${attachment.id}/file?thumb=1`);
      expect(thumb.headers.get('content-type')).toBe('image/webp');
      expect((await sharp(Buffer.from(await thumb.arrayBuffer())).metadata()).width).toBe(400);
      expect(
        (
          await t.app.request(`/api/collections/${t.collectionId}/attachments/${attachment.id}/file`, {
            headers: { cookie: t.cookie, 'if-none-match': file.headers.get('etag') ?? '' },
          })
        ).status,
      ).toBe(304);
      // Never cached without asking: after signing out or losing access the browser must ask
      // again (Codex adversarial review 2026-12-09, batch 2), and is refused.
      expect(file.headers.get('cache-control')).toBe('private, no-cache');
      const signedOut = await t.app.request(`/api/collections/${t.collectionId}/attachments/${attachment.id}/file`, {
        headers: { 'if-none-match': file.headers.get('etag') ?? '' },
      });
      expect(signedOut.status).toBe(401);

      const summary = await body(t.send('GET', '/items?view=summary'));
      expect(summary.items[0].primaryPhotoId).toBe(attachment.id);
    } finally {
      t.done();
    }
  });

  it('stores the same upload once, keeps PNGs lossless and PDFs as-is', async () => {
    const t = await appWithFiles();
    try {
      const photo = await phonePhoto(800, 600);
      const a = await body(t.upload(photo, 'a.jpg'));
      const b = await body(t.upload(photo, 'copy.jpg'));
      expect(b.attachment.id).toBe(a.attachment.id);

      const png = await sharp({ create: { width: 50, height: 50, channels: 3, background: '#fff' } })
        .png()
        .toBuffer();
      expect((await body(t.upload(png, 'receipt.png'))).attachment.mimeType).toBe('image/png');

      const pdf = new TextEncoder().encode('%PDF-1.4\n% fake receipt\n%%EOF\n');
      const order = await body(t.send('POST', '/orders', { orderedOn: '2026-11-20', currency: 'USD' }));
      const r = await body(t.upload(pdf, 'invoice.pdf', { target: 'order', targetId: order.id }));
      expect(r.attachment).toMatchObject({ mimeType: 'application/pdf', hasThumbnail: false, metadataStripped: false });
      expect(r.link).toMatchObject({ tag: 'invoice', isPrimary: false });
      const listed = await body(t.get(`/attachments?target=order&targetId=${order.id}`));
      expect(listed.items).toHaveLength(1);
    } finally {
      t.done();
    }
  });

  it('refuses unknown types, oversize files and bad targets, and edits/unlinks links', async () => {
    const t = await appWithFiles(64 * 1024);
    try {
      const exe = await t.upload(new TextEncoder().encode('MZ this is not a photo'), 'virus.jpg');
      expect(exe.status).toBe(415);
      const big = await t.upload(new Uint8Array(200 * 1024), 'big.jpg');
      expect(big.status).toBe(413);
      const photo = await phonePhoto(300, 200);
      expect((await t.upload(photo, 'x.jpg', { target: 'item', targetId: 'nope' })).status).toBe(400);

      const item = await body(t.send('POST', '/items', { category: 'locomotive' }));
      const { link } = await body(t.upload(photo, 'x.jpg', { target: 'item', targetId: item.id, caption: 'Left' }));
      const edited = await body(
        t.send('PATCH', `/attachment-links/${link.id}`, { caption: 'Right side', isShareable: true }),
      );
      expect(edited).toMatchObject({ caption: 'Right side', isShareable: true });
      expect((await t.send('DELETE', `/attachment-links/${link.id}`)).status).toBe(204);
      expect((await body(t.get(`/attachments?target=item&targetId=${item.id}`))).items).toEqual([]);
    } finally {
      t.done();
    }
  });

  it('recognizes HEIC from its bytes', () => {
    const heic = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode('ftypheic'), 0, 0, 0, 0]);
    expect(sniff(heic)).toBe('heic');
    expect(sniff(new TextEncoder().encode('GIF89a'))).toBeNull();
  });
});
