// Photos and receipts over HTTP (roadmap 1.24–1.25).
//
//   POST   /api/collections/:collectionId/attachments            multipart: file, target?, targetId?, tag?, caption?
//                                                                 -> { attachment, link } (201)
//   GET    /api/collections/:collectionId/attachments            ?target=item&targetId=…  -> { items: [link + attachment] }
//   GET    /api/collections/:collectionId/attachments/:id/file   ?thumb=1 for the 400 px thumbnail
//   PATCH  /api/collections/:collectionId/attachment-links/:id   { caption?, tag?, isPrimary?, isShareable?, sortOrder? }
//   DELETE /api/collections/:collectionId/attachment-links/:id   (removes it from that item/order; the file goes to
//                                                                  the trash when nothing uses it any more)
//
// Uploads are cleaned in the server before anything is stored (files/images.ts).

import {
  getAttachment,
  LINK_TARGETS,
  type LinkTarget,
  linkAttachment,
  listAttachments,
  registerAttachment,
  unlinkAttachment,
  updateAttachmentLink,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import { processUpload, UnsupportedFileError } from '../files/images.ts';
import type { FileStore } from '../files/store.ts';
import { say } from '../say.ts';

const BASE = '/api/collections/:collectionId';

export function attachmentRoutes(getDb: () => Db | null, getStore: () => FileStore | null, maxUploadBytes: number) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const body = async (c: Context<CollectionEnv>) => (await c.req.json().catch(() => null)) as unknown;
  const mb = Math.round(maxUploadBytes / 1024 / 1024);

  routes.post(
    `${BASE}/attachments`,
    write,
    bodyLimit({
      maxSize: maxUploadBytes,
      onError: (c) => c.json({ error: 'too_large', ...say('server.attachments.tooLarge', { size: mb }) }, 413),
    }),
    async (c) => {
      const store = getStore();
      if (!store) return c.json({ error: 'starting' }, 503);
      const form = await c.req.parseBody().catch(() => null);
      const file = form?.file;
      if (!form || !(file instanceof File)) {
        return c.json(
          { error: 'validation_failed', ...say('server.attachments.chooseFileUpload'), fields: { file: ['required'] } },
          400,
        );
      }
      let processed: Awaited<ReturnType<typeof processUpload>>;
      try {
        processed = await processUpload(new Uint8Array(await file.arrayBuffer()));
      } catch (err) {
        if (err instanceof UnsupportedFileError)
          return c.json({ error: 'unsupported_file', message: err.message }, 415);
        throw err;
      }
      const db = c.get('db');
      // Validate the target before writing anything to disk.
      const target = typeof form.target === 'string' ? form.target : null;
      const targetId = typeof form.targetId === 'string' ? form.targetId : null;
      if (target && !(LINK_TARGETS as readonly string[]).includes(target)) {
        return c.json(
          { error: 'validation_failed', ...say('server.attachments.unknownTarget'), fields: { target: ['unknown'] } },
          400,
        );
      }
      if (target && targetId) listAttachments(db, c.get('collection').id, target as LinkTarget, targetId);

      const attachment = await store.putAndRecord(processed.sha256, processed.bytes, processed.thumbnail, () =>
        registerAttachment(db, ctx(c), {
          sha256: processed.sha256,
          sizeBytes: processed.bytes.length,
          mimeType: processed.mimeType,
          originalFilename: file.name ? file.name.slice(0, 255) : null,
          widthPx: processed.widthPx,
          heightPx: processed.heightPx,
          hasThumbnail: processed.thumbnail !== null,
          metadataStripped: processed.metadataStripped,
        }),
      );
      const link =
        target && targetId
          ? linkAttachment(db, ctx(c), attachment.id, {
              target,
              targetId,
              ...(typeof form.tag === 'string' && form.tag ? { tag: form.tag } : {}),
              ...(typeof form.caption === 'string' && form.caption.trim() ? { caption: form.caption } : {}),
            })
          : null;
      return c.json({ attachment, link }, 201);
    },
  );

  routes.get(`${BASE}/attachments`, read, (c) => {
    const target = c.req.query('target') ?? '';
    if (!(LINK_TARGETS as readonly string[]).includes(target)) {
      return c.json({ error: 'validation_failed', ...say('server.attachments.giveTargetTargetid') }, 400);
    }
    return c.json({
      items: listAttachments(c.get('db'), c.get('collection').id, target as LinkTarget, c.req.query('targetId') ?? ''),
    });
  });

  routes.get(`${BASE}/attachments/:id/file`, read, async (c) => {
    const store = getStore();
    if (!store) return c.json({ error: 'starting' }, 503);
    const a = getAttachment(c.get('db'), c.get('collection').id, c.req.param('id'));
    const thumb = c.req.query('thumb') === '1' && a.hasThumbnail;
    const etag = `"${a.sha256}${thumb ? '-t' : ''}"`;
    const headers: Record<string, string> = {
      // Asked again every time (answered 304 when unchanged), so a file opened before signing out
      // or losing access can't be shown from the browser's cache afterwards (Codex adversarial
      // review 2026-12-09, batch 2).
      'cache-control': 'private, no-cache',
      etag,
      'content-type': thumb ? 'image/webp' : a.mimeType,
      'content-disposition': `inline; filename="${(a.originalFilename ?? 'file').replace(/[^\w.\- ]/g, '_')}"`,
    };
    // A stored file must never run as a page in RailTally's origin. (Not for PDFs: browsers
    // refuse to show a PDF in a sandboxed page, and their PDF viewers isolate it themselves.)
    if (a.mimeType !== 'application/pdf' || thumb) headers['content-security-policy'] = "sandbox; default-src 'none'";
    if (c.req.header('if-none-match') === etag) return new Response(null, { status: 304, headers });
    const bytes = await store.read(a.sha256, thumb);
    if (!bytes) return c.json({ error: 'not_found', ...say('server.attachments.fileMissingFromStorage') }, 404);
    return new Response(new Uint8Array(bytes), { headers });
  });

  routes.patch(`${BASE}/attachment-links/:id`, write, async (c) =>
    c.json(updateAttachmentLink(c.get('db'), ctx(c), c.req.param('id'), await body(c))),
  );
  routes.delete(`${BASE}/attachment-links/:id`, write, (c) => {
    unlinkAttachment(c.get('db'), ctx(c), c.req.param('id'));
    return c.body(null, 204);
  });

  return routes;
}
