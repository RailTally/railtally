// OperationsPro import and export over HTTP (roadmap 4.3 + the Ops part of 4.5). Like the roster
// routes, the upload is kept (content-addressed) so each step re-reads it instead of holding
// state in memory. A zip is kept as only the Ops files read from it: a whole JMRI profile also
// holds DecoderPro roster files with CVs, which are never stored (rule 9). Undo and the history
// use the usual import routes (routes/imports.ts).
//
//   POST /api/collections/:collectionId/jmri/ops/files   multipart: file (zip of the operations
//                                                         folder, or OperationsCarRoster.xml /
//                                                         OperationsEngineRoster.xml)
//                                                         -> { fileId, filename, cars, engines, scale, lengthUnit, jmriVersion } (201)
//   POST /api/collections/:collectionId/jmri/ops/plan    { fileId, profile?, scaleId?, choices? } -> plan
//   POST /api/collections/:collectionId/jmri/ops         { fileId, profile?, scaleId?, choices? } -> { batch, plan } (201)
//
// choices: { "car:<JMRI ID>" | "engine:<JMRI ID>": "skip" | "new" | { itemId } }.
//
// Export: upload a zip of the operations folder, download a zip of updated copies to copy into
// JMRI with JMRI closed (never written into a live profile):
//   POST …/jmri/ops/export/files   multipart: file (zip) -> { fileId, filename, cars, engines } (201)
//   POST …/jmri/ops/export/plan    { fileId, profile? } -> plan
//   POST …/jmri/ops/export         { fileId, profile?, include?: itemIds } -> zip

import { createHash } from 'node:crypto';
import {
  applyJmriOpsImport,
  getAttachment,
  type JmriOpsChoice,
  type JmriOpsData,
  planJmriOpsExport,
  planJmriOpsImport,
  prepareJmriOpsExport,
  registerAttachment,
  messageText as T,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import {
  editJmriOpsXml,
  emptyJmriOpsFile,
  JmriFileError,
  type JmriOpsEdit,
  type JmriOpsFolder,
  readJmriOps,
  readJmriOpsSettings,
  readJmriOpsZip,
  slimJmriOpsZip,
} from '@railtally/importers';
import { strToU8, zipSync } from 'fflate';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import type { FileStore } from '../files/store.ts';
import { say } from '../say.ts';

const BASE = '/api/collections/:collectionId/jmri/ops';

const Body = z.object({
  fileId: z.string().max(100),
  profile: z.string().max(100).optional(),
  scaleId: z.string().max(100).nullable().optional(),
  choices: z
    .record(
      z.string().max(220),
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

const ExportBody = z.object({
  fileId: z.string().max(100),
  profile: z.string().max(100).optional(),
  include: z.array(z.string().max(100)).max(5000).nullable().optional(),
});

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b;

/**
 * The uploaded files as Ops data, the folder (zips only) for the export, and the bytes to keep.
 * A zip is slimmed to its Ops files first (never the rest of a profile, CVs: rule 9) and read
 * back from that, so what's checked is what's kept: a zip left with no Ops files is refused.
 */
function readUpload(bytes: Uint8Array): {
  data: JmriOpsData;
  folder: JmriOpsFolder | null;
  version: string | null;
  keep: Uint8Array;
} {
  if (isZip(bytes)) {
    const whole = readJmriOpsZip(bytes);
    // A car or engine roster that's there must read as one: dropping it quietly would import
    // half the stock, or have the export start a new roster over the real one (Codex review
    // of 7ee7833). Only a settings file that isn't one is left out (it only gives the scale).
    for (const [f, kind] of [
      [whole.cars, 'car'],
      [whole.engines, 'engine'],
    ] as const) {
      if (!f) continue;
      let ok = false;
      try {
        ok = readJmriOps(f.text).kind === kind;
      } catch {
        // unreadable: refused below, naming the file
      }
      if (!ok) throw new JmriFileError(T('server.jmri.opsNotRoster', { file: f.path }));
    }
    const keep = slimJmriOpsZip(whole);
    const folder = readJmriOpsZip(keep);
    const cars = folder.cars ? readJmriOps(folder.cars.text) : null;
    const engines = folder.engines ? readJmriOps(folder.engines.text) : null;
    const settings = folder.settings ? readJmriOpsSettings(folder.settings.text) : { scale: null, lengthUnit: null };
    return {
      data: {
        cars: cars?.entries ?? [],
        engines: engines?.entries ?? [],
        scale: settings.scale,
        lengthUnit: settings.lengthUnit,
      },
      folder,
      version: cars?.jmriVersion ?? engines?.jmriVersion ?? null,
      keep,
    };
  }
  const file = readJmriOps(new TextDecoder().decode(bytes));
  return {
    data: {
      cars: file.kind === 'car' ? file.entries : [],
      engines: file.kind === 'engine' ? file.entries : [],
      scale: null,
      lengthUnit: null,
    },
    folder: null,
    version: file.jmriVersion,
    keep: bytes,
  };
}

export function jmriOpsRoutes(getDb: () => Db | null, getStore: () => FileStore | null, maxUploadBytes: number) {
  const routes = new Hono<CollectionEnv>();
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });
  const unsupported = (c: Context<CollectionEnv>, message: string) =>
    c.json({ error: 'unsupported_file', message }, 415);

  const store = async (c: Context<CollectionEnv>, file: File, bytes: Uint8Array) => {
    const s = getStore() as FileStore;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return s.putAndRecord(sha256, bytes, null, () =>
      registerAttachment(c.get('db'), ctx(c), {
        sha256,
        sizeBytes: bytes.length,
        mimeType: isZip(bytes) ? 'application/zip' : 'application/xml',
        originalFilename: file.name.slice(0, 255) || null,
        hasThumbnail: false,
        metadataStripped: false,
      }),
    );
  };

  const load = async (c: Context<CollectionEnv>, fileId: string) => {
    const s = getStore();
    if (!s) throw new JmriFileError('Storage is not ready.');
    const a = getAttachment(c.get('db'), c.get('collection').id, fileId);
    const bytes = await s.read(a.sha256);
    if (!bytes) throw new JmriFileError('The uploaded file is missing from storage. Upload it again.');
    return { attachment: a, ...readUpload(new Uint8Array(bytes)) };
  };

  const upload = (exportOnly: boolean) =>
    routes.post(
      `${BASE}${exportOnly ? '/export' : ''}/files`,
      write,
      bodyLimit({
        maxSize: maxUploadBytes,
        onError: (c) => c.json({ error: 'too_large', ...say('server.jmri.fileTooLarge') }, 413),
      }),
      async (c) => {
        if (!getStore()) return c.json({ error: 'starting' }, 503);
        const form = await c.req.parseBody().catch(() => null);
        const file = form?.file;
        if (!(file instanceof File))
          return c.json({ error: 'validation_failed', ...say('server.jmri.chooseFile') }, 400);
        const bytes = new Uint8Array(await file.arrayBuffer());
        let read: ReturnType<typeof readUpload>;
        try {
          if (exportOnly && !isZip(bytes)) throw new JmriFileError(T('server.jmri.uploadOpsZip'));
          read = readUpload(bytes);
        } catch (err) {
          if (err instanceof JmriFileError) return unsupported(c, err.message);
          throw err;
        }
        // The export can start the files for a profile with no cars yet; the import needs some.
        if (!exportOnly && !read.data.cars.length && !read.data.engines.length) {
          return unsupported(c, 'There are no cars or engines in that file.');
        }
        const a = await store(c, file, read.keep);
        return c.json(
          {
            fileId: a.id,
            filename: file.name,
            cars: read.data.cars.length,
            engines: read.data.engines.length,
            scale: read.data.scale ?? null,
            lengthUnit: read.data.lengthUnit ?? null,
            jmriVersion: read.version,
          },
          201,
        );
      },
    );
  upload(false);
  upload(true);

  routes.post(`${BASE}/plan`, write, async (c) => {
    const parsed = Body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'validation_failed', ...say('server.jmri.uploadOpsFirst') }, 400);
    try {
      const { data } = await load(c, parsed.data.fileId);
      return c.json(
        planJmriOpsImport(c.get('db'), c.get('collection').id, data, {
          profile: parsed.data.profile,
          scaleId: parsed.data.scaleId ?? null,
          choices: parsed.data.choices as Record<string, JmriOpsChoice> | undefined,
        }),
      );
    } catch (err) {
      if (err instanceof JmriFileError) return unsupported(c, err.message);
      throw err;
    }
  });

  routes.post(BASE, write, async (c) => {
    const parsed = Body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'validation_failed', ...say('server.jmri.uploadOpsFirst') }, 400);
    try {
      const { data, attachment } = await load(c, parsed.data.fileId);
      const result = applyJmriOpsImport(c.get('db'), ctx(c), data, {
        profile: parsed.data.profile,
        scaleId: parsed.data.scaleId ?? null,
        choices: parsed.data.choices as Record<string, JmriOpsChoice> | undefined,
        sourceFilename: attachment.originalFilename,
        sourceAttachmentId: attachment.id,
        ...(parsed.data.requestId
          ? { request: { id: parsed.data.requestId, fingerprint: fingerprint(parsed.data) } }
          : {}),
      });
      return c.json(result, 201);
    } catch (err) {
      if (err instanceof JmriFileError) return unsupported(c, err.message);
      throw err;
    }
  });

  // --- Export ------------------------------------------------------------------------

  routes.post(`${BASE}/export/plan`, write, async (c) => {
    const parsed = ExportBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'validation_failed', ...say('server.jmri.uploadOpsZip') }, 400);
    try {
      const { data } = await load(c, parsed.data.fileId);
      return c.json(planJmriOpsExport(c.get('db'), c.get('collection').id, data, { profile: parsed.data.profile }));
    } catch (err) {
      if (err instanceof JmriFileError) return unsupported(c, err.message);
      throw err;
    }
  });

  routes.post(`${BASE}/export`, write, async (c) => {
    const parsed = ExportBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'validation_failed', ...say('server.jmri.uploadOpsZip') }, 400);
    try {
      const { data, folder } = await load(c, parsed.data.fileId);
      if (!folder) throw new JmriFileError(T('server.jmri.uploadOpsZip'));
      const { plan, newCars, newEngines } = prepareJmriOpsExport(c.get('db'), c.get('collection').id, data, {
        profile: parsed.data.profile,
        include: parsed.data.include ?? null,
      });
      const editsFor = (kind: 'car' | 'engine') =>
        new Map<string, JmriOpsEdit>(
          plan.updates.filter((u) => u.kind === kind).map((u) => [u.entryId, { attrs: u.attrs }]),
        );
      // Files sit beside the ones uploaded; a profile with no cars yet gets new files.
      const dir = (folder.cars ?? folder.engines ?? folder.settings)?.path.replace(/[^/]*$/, '') ?? '';
      const carsFile =
        folder.cars ??
        (newCars.length ? { path: `${dir}OperationsCarRoster.xml`, text: emptyJmriOpsFile('car') } : null);
      const enginesFile =
        folder.engines ??
        (newEngines.length ? { path: `${dir}OperationsEngineRoster.xml`, text: emptyJmriOpsFile('engine') } : null);
      const files: Record<string, Uint8Array> = {};
      // Counted from the edits made, not the plan: what the read-me says is what the files hold
      // (Codex adversarial review 2026-12-09, batch 5).
      const updated = { car: 0, engine: 0 };
      if (carsFile) {
        const r = editJmriOpsXml(carsFile.text, 'car', editsFor('car'), newCars);
        const added = new Set(newCars.map((n) => n.id));
        updated.car = r.changed.filter((id) => !added.has(id)).length;
        if (r.changed.length) files[carsFile.path] = strToU8(r.xml);
      }
      if (enginesFile) {
        const r = editJmriOpsXml(enginesFile.text, 'engine', editsFor('engine'), newEngines);
        const added = new Set(newEngines.map((n) => n.id));
        updated.engine = r.changed.filter((id) => !added.has(id)).length;
        if (r.changed.length) files[enginesFile.path] = strToU8(r.xml);
      }
      files['READ-ME-FIRST.txt'] = strToU8(
        [
          T('server.jmriOpsReadme.title'),
          '',
          T('server.jmriOpsReadme.counts', {
            cars: updated.car,
            engines: updated.engine,
            addedCars: newCars.length,
            addedEngines: newEngines.length,
          }),
          '',
          T('server.jmriOpsReadme.step1'),
          T('server.jmriOpsReadme.step2'),
          T('server.jmriOpsReadme.step3', { folder: dir || './' }),
          T('server.jmriOpsReadme.step3b'),
          T('server.jmriOpsReadme.step4'),
          '',
        ].join('\r\n'),
      );
      const day = new Date().toISOString().slice(0, 10);
      return c.body(zipSync(files), 200, {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="railtally-jmri-operations-${day}.zip"`,
      });
    } catch (err) {
      if (err instanceof JmriFileError) return unsupported(c, err.message);
      throw err;
    }
  });

  return routes;
}
