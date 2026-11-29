// DecoderPro roster import over HTTP (roadmap 4.2). Like the spreadsheet import, the uploaded
// file is kept (content-addressed) so each step re-reads it instead of holding state in memory.
// Undo and the history use the usual import routes (routes/imports.ts).
//
//   POST /api/collections/:collectionId/jmri/roster/files   multipart: file (roster.xml or a loco file)
//                                                            -> { fileId, filename, kind, jmriVersion, count } (201)
//   POST /api/collections/:collectionId/jmri/roster/plan    { fileId, profile?, scaleId?, choices? } -> plan (nothing written)
//   POST /api/collections/:collectionId/jmri/roster         { fileId, profile?, scaleId?, choices? } -> { batch, plan } (201)
//
// choices: { [rosterId]: "skip" | "new" | { itemId } }. CVs are never read (packages/importers).

import { createHash } from 'node:crypto';
import {
  applyJmriRosterImport,
  getAttachment,
  type JmriRosterChoice,
  planJmriRosterImport,
  registerAttachment,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { JmriFileError, readJmriRoster } from '@railtally/importers';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import type { FileStore } from '../files/store.ts';

const BASE = '/api/collections/:collectionId/jmri/roster';

const Body = z.object({
  fileId: z.string().max(100),
  profile: z.string().max(100).optional(),
  scaleId: z.string().max(100).nullable().optional(),
  choices: z
    .record(
      z.string().max(200),
      z.union([z.literal('skip'), z.literal('new'), z.object({ itemId: z.string().max(100) })]),
    )
    .optional(),
});

export function jmriRoutes(getDb: () => Db | null, getStore: () => FileStore | null, maxUploadBytes: number) {
  const routes = new Hono<CollectionEnv>();
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const unsupported = (c: Context<CollectionEnv>, message: string) =>
    c.json({ error: 'unsupported_file', message }, 415);

  /** The stored upload, read back into roster entries. */
  const load = async (c: Context<CollectionEnv>, fileId: string) => {
    const store = getStore();
    if (!store) throw new JmriFileError('Storage is not ready.');
    const a = getAttachment(c.get('db'), c.get('collection').id, fileId);
    const bytes = await store.read(a.sha256);
    if (!bytes) throw new JmriFileError('The uploaded file is missing from storage. Upload it again.');
    return { attachment: a, roster: readJmriRoster(new TextDecoder().decode(bytes)) };
  };

  const body = async (c: Context<CollectionEnv>) => {
    const parsed = Body.safeParse(await c.req.json().catch(() => null));
    return parsed.success ? parsed.data : null;
  };

  routes.post(
    `${BASE}/files`,
    write,
    bodyLimit({
      maxSize: maxUploadBytes,
      onError: (c) => c.json({ error: 'too_large', message: 'That file is too large.' }, 413),
    }),
    async (c) => {
      const store = getStore();
      if (!store) return c.json({ error: 'starting' }, 503);
      const form = await c.req.parseBody().catch(() => null);
      const file = form?.file;
      if (!(file instanceof File)) return c.json({ error: 'validation_failed', message: 'Choose a file.' }, 400);
      const bytes = new Uint8Array(await file.arrayBuffer());
      let roster: ReturnType<typeof readJmriRoster>;
      try {
        roster = readJmriRoster(new TextDecoder().decode(bytes));
      } catch (err) {
        if (err instanceof JmriFileError) return unsupported(c, err.message);
        throw err;
      }
      if (!roster.entries.length) return unsupported(c, 'That roster has no locomotives in it.');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      await store.put(sha256, bytes, null);
      const a = registerAttachment(c.get('db'), ctx(c), {
        sha256,
        sizeBytes: bytes.length,
        mimeType: 'application/xml',
        originalFilename: file.name.slice(0, 255) || null,
        hasThumbnail: false,
        metadataStripped: false,
      });
      return c.json(
        {
          fileId: a.id,
          filename: file.name,
          kind: roster.kind,
          jmriVersion: roster.jmriVersion,
          count: roster.entries.length,
        },
        201,
      );
    },
  );

  routes.post(`${BASE}/plan`, write, async (c) => {
    const b = await body(c);
    if (!b) return c.json({ error: 'validation_failed', message: 'Upload a roster first.' }, 400);
    try {
      const { roster } = await load(c, b.fileId);
      return c.json(
        planJmriRosterImport(c.get('db'), c.get('collection').id, roster.entries, {
          profile: b.profile,
          scaleId: b.scaleId ?? null,
          choices: b.choices as Record<string, JmriRosterChoice> | undefined,
        }),
      );
    } catch (err) {
      if (err instanceof JmriFileError) return unsupported(c, err.message);
      throw err;
    }
  });

  routes.post(BASE, write, async (c) => {
    const b = await body(c);
    if (!b) return c.json({ error: 'validation_failed', message: 'Upload a roster first.' }, 400);
    try {
      const { roster, attachment } = await load(c, b.fileId);
      const result = applyJmriRosterImport(c.get('db'), ctx(c), roster.entries, {
        profile: b.profile,
        scaleId: b.scaleId ?? null,
        choices: b.choices as Record<string, JmriRosterChoice> | undefined,
        sourceFilename: attachment.originalFilename,
        sourceAttachmentId: attachment.id,
      });
      return c.json(result, 201);
    } catch (err) {
      if (err instanceof JmriFileError) return unsupported(c, err.message);
      throw err;
    }
  });

  return routes;
}
