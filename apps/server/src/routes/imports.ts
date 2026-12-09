// Spreadsheet import over HTTP (roadmap 1.27–1.28). The uploaded file is kept (content-
// addressed, like photos) so each step re-reads it instead of holding state in memory.
//
//   POST /api/collections/:collectionId/imports/files            multipart: file (.xlsx/.csv)
//                                                                  -> { fileId, filename, sheets: [{ index, name, rowCount, columnCount }] }
//   GET  /api/collections/:collectionId/imports/files/:fileId/sheets/:index   ?rows=60  -> { name, rows }
//   POST /api/collections/:collectionId/imports/plan             { fileId, sheet, mapping } -> plan (nothing written)
//   POST /api/collections/:collectionId/imports                  { fileId, sheet, mapping } -> { batch, plan } (201)
//   GET  /api/collections/:collectionId/imports                  -> { items: batches }
//   GET  /api/collections/:collectionId/imports/:id/undo-preview -> { kept: [{ type, id, name, reason }] }
//   POST /api/collections/:collectionId/imports/:id/undo         -> { removed, keptReferences, kept }
//   POST /api/collections/:collectionId/imports/clear-history    -> { cleared }  (undone + failed only)
//   GET  /api/collections/:collectionId/import-mappings          ?fingerprint=

import { createHash } from 'node:crypto';
import {
  applyImport,
  applyUpdate,
  clearImportHistory,
  getAttachment,
  listImportBatches,
  listImportMappings,
  planImport,
  planUpdate,
  previewUndoImport,
  registerAttachment,
  undoImport,
} from '@railtally/core';
import type { Db } from '@railtally/db';
import { columnLetters, MAX_COLS, MAX_ROWS, readSpreadsheet, type Sheet, SpreadsheetError } from '@railtally/importers';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { actorFor, type CollectionEnv, requireCollection } from '../access.ts';
import type { FileStore } from '../files/store.ts';
import { say } from '../say.ts';

const BASE = '/api/collections/:collectionId';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function importRoutes(getDb: () => Db | null, getStore: () => FileStore | null, maxUploadBytes: number) {
  const routes = new Hono<CollectionEnv>();
  const read = requireCollection(getDb, 'read');
  const write = requireCollection(getDb, 'write');
  const ctx = (c: Context<CollectionEnv>) => ({ collectionId: c.get('collection').id, actor: actorFor(c.var) });

  /** The stored upload, read back into sheets. */
  const load = async (c: Context<CollectionEnv>, fileId: string) => {
    const store = getStore();
    if (!store) throw new SpreadsheetError('Storage is not ready.');
    const a = getAttachment(c.get('db'), c.get('collection').id, fileId);
    const bytes = await store.read(a.sha256);
    if (!bytes) throw new SpreadsheetError('The uploaded file is missing from storage. Upload it again.');
    return { attachment: a, sheets: readSpreadsheet(new Uint8Array(bytes), a.originalFilename ?? 'upload') };
  };
  const pickSheet = (sheets: Sheet[], index: unknown): Sheet => {
    const s = sheets[Number(index)];
    if (!s) throw new SpreadsheetError('No such sheet in that file.');
    return s;
  };
  /** A sheet to plan or import from: one with data past the limits is refused, never cut short. */
  class SheetCutOff extends Error {}
  const importableSheet = (sheets: Sheet[], index: unknown): Sheet => {
    const s = pickSheet(sheets, index);
    if (s.cutOff) throw new SheetCutOff();
    return s;
  };
  const fail = (c: Context<CollectionEnv>, err: unknown) => {
    if (err instanceof SheetCutOff) {
      return c.json(
        {
          error: 'unsupported_file',
          ...say('server.imports.sheetCutOff', { rows: MAX_ROWS, column: columnLetters(MAX_COLS - 1) }),
        },
        415,
      );
    }
    if (err instanceof SpreadsheetError) return c.json({ error: 'unsupported_file', message: err.message }, 415);
    throw err;
  };

  routes.post(
    `${BASE}/imports/files`,
    write,
    bodyLimit({
      maxSize: maxUploadBytes,
      onError: (c) => c.json({ error: 'too_large', ...say('server.imports.fileTooLarge') }, 413),
    }),
    async (c) => {
      const store = getStore();
      if (!store) return c.json({ error: 'starting' }, 503);
      const form = await c.req.parseBody().catch(() => null);
      const file = form?.file;
      if (!(file instanceof File))
        return c.json({ error: 'validation_failed', ...say('server.imports.chooseFile') }, 400);
      const bytes = new Uint8Array(await file.arrayBuffer());
      let sheets: Sheet[];
      try {
        sheets = readSpreadsheet(bytes, file.name);
      } catch (err) {
        return fail(c, err);
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const isXlsx = bytes[0] === 0x50 && bytes[1] === 0x4b;
      const a = await store.putAndRecord(sha256, bytes, null, () =>
        registerAttachment(c.get('db'), ctx(c), {
          sha256,
          sizeBytes: bytes.length,
          mimeType: isXlsx ? XLSX : 'text/csv',
          originalFilename: file.name.slice(0, 255) || null,
          hasThumbnail: false,
          metadataStripped: false,
        }),
      );
      return c.json(
        {
          fileId: a.id,
          filename: file.name,
          kind: isXlsx ? 'xlsx' : 'csv',
          sheets: sheets.map((s, index) => ({
            index,
            name: s.name,
            rowCount: s.rows.length,
            columnCount: s.rows[0]?.length ?? 0,
            // Has data past the limits: can be looked at, not imported (it's refused at preview).
            ...(s.cutOff ? { cutOff: true } : {}),
          })),
        },
        201,
      );
    },
  );

  routes.get(`${BASE}/imports/files/:fileId/sheets/:index`, read, async (c) => {
    try {
      const { sheets } = await load(c, c.req.param('fileId'));
      const s = pickSheet(sheets, c.req.param('index'));
      const limit = Math.min(Number(c.req.query('rows') ?? 60) || 60, 500);
      return c.json({ name: s.name, rowCount: s.rows.length, rows: s.rows.slice(0, limit) });
    } catch (err) {
      return fail(c, err);
    }
  });

  const isUpdate = (mapping: unknown) => (mapping as { mode?: string } | null)?.mode === 'update';
  const body = async (c: Context<CollectionEnv>) =>
    ((await c.req.json().catch(() => null)) ?? {}) as {
      fileId?: string;
      sheet?: number;
      mapping?: unknown;
      requestId?: unknown;
    };

  routes.post(`${BASE}/imports/plan`, write, async (c) => {
    const b = await body(c);
    try {
      const { sheets } = await load(c, String(b.fileId ?? ''));
      const sheet = importableSheet(sheets, b.sheet);
      // "Update existing items" (mode update) matches rows by RailTally ID instead of creating.
      const plan = isUpdate(b.mapping)
        ? planUpdate(c.get('db'), c.get('collection').id, sheet, b.mapping)
        : planImport(c.get('db'), c.get('collection').id, sheet, b.mapping);
      return c.json(plan);
    } catch (err) {
      return fail(c, err);
    }
  });

  routes.post(`${BASE}/imports`, write, async (c) => {
    const b = await body(c);
    try {
      const { sheets, attachment } = await load(c, String(b.fileId ?? ''));
      const input = {
        sheet: importableSheet(sheets, b.sheet),
        mapping: b.mapping,
        sourceKind: attachment.mimeType === XLSX ? ('xlsx' as const) : ('csv' as const),
        sourceFilename: attachment.originalFilename,
        sourceAttachmentId: attachment.id,
        // Sent again with the same id (its reply was lost): the first import is the answer.
        ...(typeof b.requestId === 'string'
          ? {
              request: {
                id: b.requestId,
                fingerprint: createHash('sha256')
                  .update(JSON.stringify([b.fileId ?? null, b.sheet ?? null, b.mapping ?? null]))
                  .digest('hex'),
              },
            }
          : {}),
      };
      const result = isUpdate(b.mapping)
        ? applyUpdate(c.get('db'), ctx(c), input)
        : applyImport(c.get('db'), ctx(c), input);
      return c.json(result, 201);
    } catch (err) {
      return fail(c, err);
    }
  });

  routes.get(`${BASE}/imports`, read, (c) => c.json({ items: listImportBatches(c.get('db'), c.get('collection').id) }));
  // Before /imports/:id routes. Forgets undone and failed imports (applied ones stay).
  routes.post(`${BASE}/imports/clear-history`, write, (c) => c.json(clearImportHistory(c.get('db'), ctx(c))));
  routes.get(`${BASE}/imports/:id/undo-preview`, read, (c) =>
    c.json(previewUndoImport(c.get('db'), c.get('collection').id, c.req.param('id'))),
  );
  routes.post(`${BASE}/imports/:id/undo`, write, (c) => c.json(undoImport(c.get('db'), ctx(c), c.req.param('id'))));
  routes.get(`${BASE}/import-mappings`, read, (c) =>
    c.json({ items: listImportMappings(c.get('db'), c.get('collection').id, c.req.query('fingerprint')) }),
  );

  return routes;
}
