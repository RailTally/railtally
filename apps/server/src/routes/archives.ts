// Archives over HTTP (roadmap 1.31). Install-wide and instance-admin only: an archive holds
// every collection and every account (password hashes included). Browser logins only, never
// API tokens.
//
//   GET  /api/admin/archives                    -> { folder, schedule, nextRun, archives }
//   PUT  /api/admin/archives/schedule           { mode, everyDays, time, keep, folder }
//   POST /api/admin/archives                    { withoutMissing? } -> archive info (201); a "manual"
//                                               archive now (refused while files are missing, unless
//                                               withoutMissing)
//   GET  /api/admin/archives/:name              download
//   POST /api/admin/archives/:name/restore      restore a stored archive
//   POST /api/admin/restore                     body: the .zip itself (application/zip); restore it
//   POST /api/admin/reset                       { keepBackups, confirm: "DELETE EVERYTHING" }; wipe and
//                                               go back to first-run setup
//   GET  /api/admin/missing-files               -> { files }: what the attachments folder lacks
//   POST /api/admin/missing-files/recover       look for them in the stored archives
//   POST /api/admin/missing-files/recover-upload body: an archive .zip; look for them in it
//   POST /api/admin/missing-files/forget        { ids }: remove those records and their links
//   POST /api/admin/missing-files/:id/replace   form with `file`: put it in the missing one's place

import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ArchiveSchedule, parseInput } from '@railtally/core';
import type { Db } from '@railtally/db';
import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { ArchiveError } from '../archive.ts';
import { type ArchiveService, insideAttachments } from '../archive-service.ts';
import type { AuthEnv } from '../auth/routes.ts';
import { UnsupportedFileError } from '../files/images.ts';
import { say } from '../say.ts';

const MAX_RESTORE_BYTES = 20 * 1024 * 1024 * 1024; // 20 GB
class UploadTooLarge extends Error {}
/** Typed to confirm a reset; checked here too so a stray request can't wipe the install. */
export const RESET_PHRASE = 'DELETE EVERYTHING';

export function archiveRoutes(
  getService: () => ArchiveService | null,
  tempDir: string,
  maxRestoreBytes = MAX_RESTORE_BYTES,
  maxUploadBytes = 30 * 1024 * 1024,
  /** Refuses (throws an ArchiveError) a restore that would leave no administrator able to sign in. */
  restoreCheck?: (db: Db) => void,
) {
  const routes = new Hono<AuthEnv>();
  const admin: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'unauthenticated' }, 401);
    if (c.get('apiToken')) return c.json({ error: 'forbidden', reason: 'archives need a browser login' }, 403);
    if (!user.isInstanceAdmin) return c.json({ error: 'forbidden', reason: 'only an administrator can do this' }, 403);
    if (!getService()) return c.json({ error: 'starting' }, 503);
    return next();
  };
  const svc = () => getService() as ArchiveService;
  const fail = (c: Parameters<MiddlewareHandler<AuthEnv>>[0], err: unknown) => {
    if (err instanceof ArchiveError) return c.json({ error: 'archive_failed', ...say(err.key, err.params) }, 400);
    throw err;
  };

  routes.get('/api/admin/archives', admin, async (c) => {
    try {
      return c.json({
        folder: svc().folder(),
        schedule: svc().schedule(),
        nextRun: svc().nextRun(),
        lastFailure: svc().lastFailure(),
        archives: await svc().list(),
      });
    } catch (err) {
      return fail(c, err);
    }
  });

  routes.put('/api/admin/archives/schedule', admin, async (c) => {
    // The whole schedule is checked before the disk is touched: the probe below creates the
    // folder, and a request refused for another field must not leave one behind (TS-3).
    const input = parseInput(ArchiveSchedule, await c.req.json().catch(() => null));
    // Refused before anything is written: the probe below would create it (Antigravity review).
    if (input.folder && (await insideAttachments(input.folder, svc().attachmentsDir))) {
      return c.json(
        {
          error: 'validation_failed',
          ...say('server.archives.folderInsideAttachments'),
          fields: { folder: ['inside attachments'] },
        },
        400,
      );
    }
    // Check the folder can be written before accepting it.
    if (input.folder) {
      const probe = path.join(path.resolve(input.folder), `.railtally-write-test-${Date.now()}`);
      try {
        await mkdir(path.dirname(probe), { recursive: true });
        await writeFile(probe, 'ok');
        await rm(probe, { force: true });
      } catch {
        return c.json(
          {
            error: 'validation_failed',
            ...say('server.archives.railtallyTWriteFolder'),
            fields: { folder: ['not writable'] },
          },
          400,
        );
      }
    }
    return c.json({ schedule: svc().setSchedule(input), nextRun: svc().nextRun() });
  });

  routes.post('/api/admin/archives', admin, async (c) => {
    const input = (await c.req.json().catch(() => null)) as { withoutMissing?: unknown } | null;
    try {
      return c.json(await svc().create('manual', { withoutMissing: input?.withoutMissing === true }), 201);
    } catch (err) {
      return fail(c, err);
    }
  });

  routes.get('/api/admin/archives/:name', admin, async (c) => {
    try {
      const file = svc().pathOf(c.req.param('name'));
      const info = await stat(file);
      return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
        headers: {
          'content-type': 'application/zip',
          'content-length': String(info.size),
          'content-disposition': `attachment; filename="${c.req.param('name')}"`,
          'cache-control': 'no-store',
        },
      });
    } catch (err) {
      if (err instanceof ArchiveError) return fail(c, err);
      return c.json({ error: 'not_found' }, 404);
    }
  });

  routes.post('/api/admin/archives/:name/restore', admin, async (c) => {
    try {
      const manifest = await svc().restore(svc().pathOf(c.req.param('name')), { check: restoreCheck });
      return c.json({ restored: true, from: manifest });
    } catch (err) {
      return fail(c, err);
    }
  });

  routes.post('/api/admin/reset', admin, async (c) => {
    const input = (await c.req.json().catch(() => null)) as { keepBackups?: unknown; confirm?: unknown } | null;
    if (input?.confirm !== RESET_PHRASE || typeof input.keepBackups !== 'boolean') {
      return c.json(
        { error: 'validation_failed', ...say('server.archives.typePhrase', { phrase: RESET_PHRASE }) },
        400,
      );
    }
    try {
      return c.json({ reset: true, ...(await svc().reset({ keepBackups: input.keepBackups })) });
    } catch (err) {
      return fail(c, err);
    }
  });

  /**
   * Streams an uploaded archive to a temporary file and runs `use` on it (the file is deleted
   * afterwards). Archives with photos can be large; the limit counts the bytes that actually
   * arrive, since a chunked upload has no Content-Length (Codex review #17).
   */
  const withUploadedZip = async (
    c: Parameters<MiddlewareHandler<AuthEnv>>[0],
    use: (file: string) => Promise<Response>,
  ) => {
    const length = Number(c.req.header('content-length') ?? 0);
    if (length > maxRestoreBytes) return c.json({ error: 'too_large', ...say('server.archives.archiveTooLarge') }, 413);
    const body = c.req.raw.body;
    if (!body) return c.json({ error: 'validation_failed', ...say('server.archives.sendArchiveFileRequest') }, 400);
    await mkdir(tempDir, { recursive: true });
    const upload = path.join(tempDir, `upload-${Date.now()}-${randomUUID()}.zip`);
    try {
      let received = 0;
      const limit = new Transform({
        transform(chunk: Buffer, _enc, done) {
          received += chunk.length;
          if (received > maxRestoreBytes) done(new UploadTooLarge());
          else done(null, chunk);
        },
      });
      try {
        await pipeline(
          Readable.fromWeb(body as import('node:stream/web').ReadableStream),
          limit,
          createWriteStream(upload),
        );
      } catch (err) {
        if (err instanceof UploadTooLarge) {
          return c.json({ error: 'too_large', ...say('server.archives.archiveTooLarge') }, 413);
        }
        throw err;
      }
      return await use(upload);
    } catch (err) {
      return fail(c, err);
    } finally {
      await rm(upload, { force: true });
    }
  };

  routes.post('/api/admin/restore', admin, (c) =>
    withUploadedZip(c, async (upload) => {
      const manifest = await svc().restore(upload, { check: restoreCheck });
      return c.json({ restored: true, from: manifest });
    }),
  );

  // --- Missing files (2026-12-09) ---------------------------------------------------------

  routes.get('/api/admin/missing-files', admin, async (c) => {
    try {
      return c.json({ files: await svc().missing() });
    } catch (err) {
      return fail(c, err);
    }
  });

  routes.post('/api/admin/missing-files/recover', admin, async (c) => {
    try {
      return c.json(await svc().recover(undefined, { kind: 'user' as const, userId: c.get('user')?.id ?? null }));
    } catch (err) {
      return fail(c, err);
    }
  });

  routes.post('/api/admin/missing-files/recover-upload', admin, (c) =>
    withUploadedZip(c, async (upload) =>
      c.json(await svc().recover(upload, { kind: 'user' as const, userId: c.get('user')?.id ?? null })),
    ),
  );

  routes.post('/api/admin/missing-files/forget', admin, async (c) => {
    const input = (await c.req.json().catch(() => null)) as { ids?: unknown } | null;
    const raw: unknown = input?.ids;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10_000 || !raw.every((x) => typeof x === 'string')) {
      return c.json(
        { error: 'validation_failed', ...say('server.archives.chooseMissingFiles'), fields: { ids: ['required'] } },
        400,
      );
    }
    const ids = raw as string[];
    try {
      return c.json({
        forgotten: await svc().forget(ids, { kind: 'user' as const, userId: c.get('user')?.id ?? null }),
      });
    } catch (err) {
      return fail(c, err);
    }
  });

  const mb = Math.round(maxUploadBytes / 1024 / 1024);
  routes.post(
    '/api/admin/missing-files/:id/replace',
    admin,
    bodyLimit({
      maxSize: maxUploadBytes,
      onError: (c) => c.json({ error: 'too_large', ...say('server.attachments.tooLarge', { size: mb }) }, 413),
    }),
    async (c) => {
      const form = await c.req.parseBody().catch(() => null);
      const file = form?.file;
      if (!form || !(file instanceof File)) {
        return c.json(
          { error: 'validation_failed', ...say('server.attachments.chooseFileUpload'), fields: { file: ['required'] } },
          400,
        );
      }
      try {
        const result = await svc().replace(c.req.param('id'), new Uint8Array(await file.arrayBuffer()), {
          kind: 'user' as const,
          userId: c.get('user')?.id ?? null,
        });
        return c.json(result);
      } catch (err) {
        if (err instanceof UnsupportedFileError)
          return c.json({ error: 'unsupported_file', message: err.message }, 415);
        return fail(c, err);
      }
    },
  );

  return routes;
}
