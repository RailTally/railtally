// Archives over HTTP (roadmap 1.31). Install-wide and instance-admin only: an archive holds
// every collection and every account (password hashes included). Browser logins only, never
// API tokens.
//
//   GET  /api/admin/archives                    -> { folder, schedule, nextRun, archives }
//   PUT  /api/admin/archives/schedule           { mode, everyDays, time, keep, folder }
//   POST /api/admin/archives                    -> archive info (201); a "manual" archive now
//   GET  /api/admin/archives/:name              download
//   POST /api/admin/archives/:name/restore      restore a stored archive
//   POST /api/admin/restore                     body: the .zip itself (application/zip); restore it
//   POST /api/admin/reset                       { keepBackups, confirm: "DELETE EVERYTHING" }; wipe and
//                                               go back to first-run setup

import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Hono, type MiddlewareHandler } from 'hono';
import { ArchiveError } from '../archive.ts';
import type { ArchiveService } from '../archive-service.ts';
import type { AuthEnv } from '../auth/routes.ts';
import { say } from '../say.ts';

const MAX_RESTORE_BYTES = 20 * 1024 * 1024 * 1024; // 20 GB
class UploadTooLarge extends Error {}
/** Typed to confirm a reset; checked here too so a stray request can't wipe the install. */
export const RESET_PHRASE = 'DELETE EVERYTHING';

export function archiveRoutes(
  getService: () => ArchiveService | null,
  tempDir: string,
  maxRestoreBytes = MAX_RESTORE_BYTES,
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
        archives: await svc().list(),
      });
    } catch (err) {
      return fail(c, err);
    }
  });

  routes.put('/api/admin/archives/schedule', admin, async (c) => {
    const input = (await c.req.json().catch(() => null)) as { folder?: string | null } | null;
    // Check the folder can be written before accepting it.
    if (input?.folder) {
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
    try {
      return c.json(await svc().create('manual'), 201);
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
      const manifest = await svc().restore(svc().pathOf(c.req.param('name')));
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

  routes.post('/api/admin/restore', admin, async (c) => {
    const length = Number(c.req.header('content-length') ?? 0);
    if (length > maxRestoreBytes) return c.json({ error: 'too_large', ...say('server.archives.archiveTooLarge') }, 413);
    const body = c.req.raw.body;
    if (!body) return c.json({ error: 'validation_failed', ...say('server.archives.sendArchiveFileRequest') }, 400);
    await mkdir(tempDir, { recursive: true });
    const upload = path.join(tempDir, `upload-${Date.now()}.zip`);
    try {
      // Stream to disk: archives with photos can be large. The limit counts the bytes that
      // actually arrive, since a chunked upload has no Content-Length (Codex review #17).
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
      const manifest = await svc().restore(upload);
      return c.json({ restored: true, from: manifest });
    } catch (err) {
      return fail(c, err);
    } finally {
      await rm(upload, { force: true });
    }
  });

  return routes;
}
