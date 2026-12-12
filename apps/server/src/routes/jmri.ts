// DecoderPro roster import over HTTP (roadmap 4.2). Like the spreadsheet import, the upload is
// kept (content-addressed) so each step re-reads it instead of holding state in memory, but
// only as the roster entries RailTally reads (JSON), never the XML: roster files hold CVs,
// which RailTally must never store, not even as an attachment or in an archive (rule 9,
// Codex review #10). Undo and the history use the usual import routes (routes/imports.ts).
//
//   POST /api/collections/:collectionId/jmri/roster/files   multipart: file (roster.xml or a loco file)
//                                                            -> { fileId, filename, kind, jmriVersion, count } (201)
//   POST /api/collections/:collectionId/jmri/roster/plan    { fileId, profile?, scaleId?, choices? } -> plan (nothing written)
//   POST /api/collections/:collectionId/jmri/roster         { fileId, profile?, scaleId?, choices? } -> { batch, plan } (201)
//
// choices: { [rosterId]: "skip" | "new" | { itemId } }. CVs are never read (packages/importers).
//
// Export (roadmap 4.5): the person uploads a zip of their JMRI roster folder and downloads a zip
// of updated copies to put in a staging folder (never written into a live JMRI profile):
//   POST /api/collections/:collectionId/jmri/roster/export/files  multipart: file (zip) -> { fileId, filename, count } (201)
//   POST /api/collections/:collectionId/jmri/roster/export/plan   { fileId, profile? } -> plan
//   POST /api/collections/:collectionId/jmri/roster/export        { fileId, profile?, include?: itemIds } -> zip
// The uploaded zip (CVs and all) waits in a scratch folder outside attachments and archives,
// is deleted once the export is made, and anything left there over a day is swept away.

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  applyJmriRosterImport,
  getAttachment,
  type JmriRosterChoice,
  planJmriRosterExport,
  planJmriRosterImport,
  prepareJmriRosterExport,
  registerAttachment,
  messageText as T,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import {
  addToJmriRosterIndex,
  editJmriRosterXml,
  type JmriExtraValue,
  JmriFileError,
  type JmriLetteringEdit,
  type JmriRoster,
  jmriLocomotiveFile,
  readJmriRoster,
  readJmriRosterZip,
} from '@railtally/importers';
import { strToU8, zipSync } from 'fflate';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import type { FileStore } from '../files/store.ts';
import { ROSTER_JSON } from '../jmri-cleanup.ts';
import { say } from '../say.ts';

/** A stored roster upload, every field the matching and export read (TS-5, Codex review). */
const nullableText = z.string().nullable();
/**
 * JMRI's other fields, checked without recursion: a deeply nested one that uploaded fine must not
 * overflow the stack when it is read back (Codex review).
 */
function isExtraValue(value: unknown): value is JmriExtraValue {
  const left: unknown[] = [value];
  while (left.length) {
    const v = left.pop();
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') continue;
    if (Array.isArray(v)) for (const x of v) left.push(x);
    else if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype)
      for (const x of Object.values(v)) left.push(x);
    else return false;
  }
  return true;
}
const ExtraValue = z.custom<JmriExtraValue>(isExtraValue);
const StoredRoster = z.object({
  entries: z.array(
    z.object({
      id: z.string().min(1),
      fileName: nullableText,
      roadName: nullableText,
      roadNumber: nullableText,
      mfg: nullableText,
      model: nullableText,
      owner: nullableText,
      comment: nullableText,
      dccAddress: z.number().nullable(),
      longAddress: z.boolean().nullable(),
      decoderModel: nullableText,
      decoderFamily: nullableText,
      decoderManufacturerId: z.number().nullable(),
      decoderProductId: nullableText,
      functionLabels: z.record(z.string(), z.string()),
      rosterGroups: z.array(z.string()),
      attributes: z.record(z.string(), z.string()),
      dateUpdated: nullableText,
      extra: z.record(z.string(), ExtraValue),
    }),
  ),
  jmriVersion: nullableText,
  kind: z.enum(['index', 'locomotive']),
});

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
  /** One per preview, so an import sent again isn't applied twice (Codex adversarial review, batch 5). */
  requestId: z.string().max(100).optional(),
});

/** What an import request asks for, so a reused request id with other content is refused. */
const fingerprint = (b: { fileId: string; profile?: string; scaleId?: string | null; choices?: unknown }) =>
  createHash('sha256')
    .update(JSON.stringify([b.fileId, b.profile ?? '', b.scaleId ?? null, b.choices ?? {}]))
    .digest('hex');

/** How long an uploaded roster zip may wait for its export. */
const EXPORT_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const EXPORT_ID = /^[0-9a-f-]{36}$/;
/** Uploads waiting per collection; older ones go (bounds the disk, e.g. on the demo). */
const EXPORT_UPLOADS_KEPT = 3;

export function jmriRoutes(
  getDb: () => Db | null,
  getStore: () => FileStore | null,
  maxUploadBytes: number,
  scratchDir: string,
) {
  const exportDir = path.join(scratchDir, 'jmri-export');
  // One folder per collection: an upload is only ever read back by its own collection
  // (Codex review of 1548ea3). Collection ids are UUIDs, checked anyway.
  const exportFile = (collectionId: string, id: string) => {
    if (!EXPORT_ID.test(id) || !EXPORT_ID.test(collectionId)) throw new JmriFileError(T('server.jmri.uploadAgain'));
    return path.join(exportDir, collectionId, `${id}.zip`);
  };
  const expired = (mtimeMs: number) => Date.now() - mtimeMs > EXPORT_UPLOAD_TTL_MS;
  /** Removes uploads older than a day (an export that was never finished). */
  const sweepExports = async () => {
    const files = await readdir(exportDir, { recursive: true, withFileTypes: true }).catch(() => []);
    for (const e of files) {
      if (!e.isFile()) continue;
      const full = path.join(e.parentPath, e.name);
      const s = await stat(full).catch(() => null);
      // A file that can't go now (locked on Windows) is tried again next time.
      if (s && expired(s.mtimeMs)) await rm(full, { force: true }).catch(() => {});
    }
  };
  /** Keeps the newest few uploads in a collection's folder (Antigravity review). */
  const keepNewest = async (folder: string, justMade: string) => {
    const names = (await readdir(folder).catch(() => [] as string[])).filter((n) => n !== justMade);
    const dated = await Promise.all(
      names.map(async (n) => ({ n, t: (await stat(path.join(folder, n)).catch(() => null))?.mtimeMs ?? 0 })),
    );
    dated.sort((a, b) => b.t - a.t);
    // The one just uploaded always stays, even if the clock gives two the same time.
    for (const old of dated.slice(EXPORT_UPLOADS_KEPT - 1)) await rm(path.join(folder, old.n), { force: true });
  };
  // At start and every hour, so an abandoned upload doesn't wait for the next one.
  const sweepQuietly = () => {
    sweepExports().catch(() => {});
  };
  sweepQuietly();
  setInterval(sweepQuietly, 60 * 60 * 1000).unref();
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
    const text = new TextDecoder().decode(bytes);
    // Uploads from before 0.5.7 were kept as the XML itself.
    const roster: JmriRoster = a.mimeType === ROSTER_JSON ? storedRoster(text) : readJmriRoster(text);
    return { attachment: a, roster };
  };
  /**
   * Written by this server, but it can come back through a restore from another version: one
   * that doesn't read as a roster asks for a new upload instead of failing deep in matching (TS-5).
   */
  const storedRoster = (text: string): JmriRoster => {
    let value: unknown = null;
    try {
      value = JSON.parse(text);
    } catch {}
    const read = StoredRoster.safeParse(value);
    if (!read.success) throw new JmriFileError(T('server.jmri.storedRosterUnreadable'));
    return read.data;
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
      onError: (c) => c.json({ error: 'too_large', ...say('server.jmri.fileTooLarge') }, 413),
    }),
    async (c) => {
      const store = getStore();
      if (!store) return c.json({ error: 'starting' }, 503);
      const form = await c.req.parseBody().catch(() => null);
      const file = form?.file;
      if (!(file instanceof File)) return c.json({ error: 'validation_failed', ...say('server.jmri.chooseFile') }, 400);
      const bytes = new Uint8Array(await file.arrayBuffer());
      let roster: ReturnType<typeof readJmriRoster>;
      try {
        roster = readJmriRoster(new TextDecoder().decode(bytes));
      } catch (err) {
        if (err instanceof JmriFileError) return unsupported(c, err.message);
        throw err;
      }
      if (!roster.entries.length) return unsupported(c, 'That roster has no locomotives in it.');
      // Only what was read is kept, never the file (CVs: rule 9).
      const kept = strToU8(JSON.stringify(roster));
      const sha256 = createHash('sha256').update(kept).digest('hex');
      const a = await store.putAndRecord(sha256, kept, null, () =>
        registerAttachment(c.get('db'), ctx(c), {
          sha256,
          sizeBytes: kept.length,
          mimeType: ROSTER_JSON,
          originalFilename: file.name.slice(0, 255) || null,
          hasThumbnail: false,
          metadataStripped: false,
        }),
      );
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
    if (!b) return c.json({ error: 'validation_failed', ...say('server.jmri.uploadRosterFirst') }, 400);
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
    if (!b) return c.json({ error: 'validation_failed', ...say('server.jmri.uploadRosterFirst') }, 400);
    try {
      const { roster, attachment } = await load(c, b.fileId);
      const result = applyJmriRosterImport(c.get('db'), ctx(c), roster.entries, {
        profile: b.profile,
        scaleId: b.scaleId ?? null,
        choices: b.choices as Record<string, JmriRosterChoice> | undefined,
        sourceFilename: attachment.originalFilename,
        sourceAttachmentId: attachment.id,
        ...(b.requestId ? { request: { id: b.requestId, fingerprint: fingerprint(b) } } : {}),
      });
      return c.json(result, 201);
    } catch (err) {
      if (err instanceof JmriFileError) return unsupported(c, err.message);
      throw err;
    }
  });

  // --- Export ------------------------------------------------------------------------

  const ExportBody = z.object({
    fileId: z.string().max(100),
    profile: z.string().max(100).optional(),
    include: z.array(z.string().max(100)).max(5000).nullable().optional(),
  });

  const loadFolder = async (collectionId: string, fileId: string) => {
    const file = exportFile(collectionId, fileId);
    const s = await stat(file).catch(() => null);
    if (!s || expired(s.mtimeMs)) {
      await rm(file, { force: true });
      throw new JmriFileError(T('server.jmri.uploadAgain'));
    }
    const bytes = await readFile(file);
    const folder = readJmriRosterZip(new Uint8Array(bytes));
    const roster = readJmriRoster(folder.index);
    if (roster.kind !== 'index') throw new JmriFileError('The roster.xml in that zip is not a roster index.');
    return { folder, entries: roster.entries };
  };

  routes.post(
    `${BASE}/export/files`,
    write,
    bodyLimit({
      maxSize: maxUploadBytes,
      onError: (c) => c.json({ error: 'too_large', ...say('server.jmri.fileTooLarge') }, 413),
    }),
    async (c) => {
      const form = await c.req.parseBody().catch(() => null);
      const file = form?.file;
      if (!(file instanceof File)) return c.json({ error: 'validation_failed', ...say('server.jmri.chooseFile') }, 400);
      const bytes = new Uint8Array(await file.arrayBuffer());
      let count: number;
      try {
        const folder = readJmriRosterZip(bytes);
        count = readJmriRoster(folder.index).entries.length;
      } catch (err) {
        if (err instanceof JmriFileError) return unsupported(c, err.message);
        throw err;
      }
      // Kept only until the export is made, outside attachments and archives (CVs: rule 9).
      await sweepExports();
      const id = randomUUID();
      const target = exportFile(c.get('collection').id, id);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
      await keepNewest(path.dirname(target), path.basename(target));
      return c.json({ fileId: id, filename: file.name, count }, 201);
    },
  );

  routes.post(`${BASE}/export/plan`, write, async (c) => {
    const parsed = ExportBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'validation_failed', ...say('server.jmri.uploadYourRosterZip') }, 400);
    try {
      const { folder, entries } = await loadFolder(c.get('collection').id, parsed.data.fileId);
      return c.json(
        planJmriRosterExport(c.get('db'), c.get('collection').id, entries, {
          profile: parsed.data.profile,
          folderFiles: [...folder.locoFiles.keys()],
        }),
      );
    } catch (err) {
      if (err instanceof JmriFileError) return unsupported(c, err.message);
      throw err;
    }
  });

  routes.post(`${BASE}/export`, write, async (c) => {
    const parsed = ExportBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'validation_failed', ...say('server.jmri.uploadYourRosterZip') }, 400);
    try {
      const { folder, entries } = await loadFolder(c.get('collection').id, parsed.data.fileId);
      const { plan, newLocos, saveLinks } = prepareJmriRosterExport(c.get('db'), ctx(c), entries, {
        profile: parsed.data.profile,
        include: parsed.data.include ?? null,
        folderFiles: [...folder.locoFiles.keys()],
        // Saved once the zip is built (below), so a failed export leaves no links.
        deferLinks: true,
      });
      const edits = new Map<string, JmriLetteringEdit>(
        plan.updates.map((u) => [
          u.rosterId,
          { attrs: u.attrs, ...(u.railtallyId ? { railtallyId: u.railtallyId } : {}) },
        ]),
      );
      const dir = folder.indexPath.slice(0, folder.indexPath.length - 'roster.xml'.length);
      const files: Record<string, Uint8Array> = {};
      const index = addToJmriRosterIndex(editJmriRosterXml(folder.index, edits).xml, newLocos);
      files[folder.indexPath] = strToU8(index);
      const missing: string[] = [];
      for (const u of plan.updates) {
        const f = u.fileName ? folder.locoFiles.get(u.fileName) : undefined;
        if (!f) {
          missing.push(u.fileName ?? u.rosterId);
          continue;
        }
        const one = edits.get(u.rosterId);
        files[f.path] = strToU8(editJmriRosterXml(f.text, new Map(one ? [[u.rosterId, one]] : [])).xml);
      }
      // Never over a file that's in the upload (the planner leaves those names alone).
      const taken = new Set(
        [...Object.keys(files), ...[...folder.locoFiles.values()].map((f) => f.path)].map((f) => f.toLowerCase()),
      );
      for (const n of newLocos) {
        const at = `${folder.locoDir}${n.fileName}`;
        if (taken.has(at.toLowerCase())) throw new Error(`New roster file ${n.fileName} would replace an existing one`);
        taken.add(at.toLowerCase());
        files[at] = strToU8(jmriLocomotiveFile(n));
      }
      files['READ-ME-FIRST.txt'] = strToU8(
        [
          T('server.jmriReadme.title'),
          '',
          T('server.jmriReadme.counts', { changed: plan.updates.length, added: newLocos.length }),
          '',
          T('server.jmriReadme.step1'),
          T('server.jmriReadme.step2'),
          T('server.jmriReadme.step3', { folder: dir || './' }),
          T('server.jmriReadme.step3b'),
          T('server.jmriReadme.step4'),
          ...(missing.length
            ? ['', T('server.jmriReadme.notUpdated', { files: missing.join(', ') }), T('server.jmriReadme.uploadWhole')]
            : []),
          '',
        ].join('\r\n'),
      );
      const zip = zipSync(files);
      saveLinks();
      // Tidying up after the links are saved never turns a finished export into an error (the
      // day-old sweep gets a file left behind; Codex review of ab81aa1).
      await rm(exportFile(c.get('collection').id, parsed.data.fileId), { force: true }).catch(() => undefined);
      const day = new Date().toISOString().slice(0, 10);
      return c.body(zip, 200, {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="railtally-jmri-roster-${day}.zip"`,
      });
    } catch (err) {
      if (err instanceof JmriFileError) return unsupported(c, err.message);
      throw err;
    }
  });

  return routes;
}
