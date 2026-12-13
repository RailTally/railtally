import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setInstallSetting } from '@railtally/core';
import { strToU8, Zip, ZipDeflate, zipSync } from 'fflate';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkFailure, extractArchive } from '../src/archive.ts';
import { silentLogger } from '../src/logger.ts';
import { startServer } from '../src/server.ts';
import { body, cleanups, runCleanups, tempConfig } from './helpers.ts';

afterEach(runCleanups);

async function running(options: { maxRestoreBytes?: number } = {}) {
  const config = tempConfig();
  const server = await startServer(config, { log: silentLogger, seed: null, ...options });
  cleanups.push(() => server.close());
  const res = await fetch(`${server.url}/api/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      method: 'local',
      username: 'admin',
      password: 'a long enough password',
      collectionName: 'Trains',
      baseCurrency: 'USD',
    }),
  });
  const { collection } = await body(res);
  const cookie =
    res.headers
      .getSetCookie()
      .map((l) => l.split(';')[0] ?? '')
      .find((p) => p.startsWith('railtally_session=') && p.length > 'railtally_session='.length) ?? '';
  const origin = 'http://localhost:8080';
  const call = (method: string, path: string, payload?: unknown, extra: Record<string, string> = {}) =>
    fetch(`${server.url}${path}`, {
      method,
      headers: { cookie, origin, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...extra },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  const items = async () =>
    (await body(call('GET', `/api/collections/${collection.id}/items`))).items as { name: string }[];
  return { server, config, collection, cookie, origin, call, items };
}

describe('archives', () => {
  it('archives everything, restores it, and keeps a copy of what was there before', async () => {
    const t = await running();
    const c = `/api/collections/${t.collection.id}`;
    const item = await body(t.call('POST', `${c}/items`, { category: 'structure', name: 'Station' }));
    const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#2e5e47' } })
      .jpeg()
      .toBuffer();
    const form = new FormData();
    form.set('file', new File([new Uint8Array(photo)], 'p.jpg'));
    form.set('target', 'item');
    form.set('targetId', item.id);
    const up = await body(
      fetch(`${t.server.url}${c}/attachments`, {
        method: 'POST',
        headers: { cookie: t.cookie, origin: t.origin },
        body: form,
      }),
    );

    const made = await t.call('POST', '/api/admin/archives');
    expect(made.status).toBe(201);
    const archive = await body(made);
    expect(archive.name).toMatch(/^railtally-manual-\d{8}-\d{6}\.zip$/);

    // Change things after the archive: a new item, and the photo removed.
    await t.call('POST', `${c}/items`, { category: 'structure', name: 'Added later' });
    await t.call('DELETE', `${c}/attachment-links/${up.link.id}`);
    expect((await t.items()).map((i) => i.name).sort()).toEqual(['Added later', 'Station']);

    const restored = await t.call('POST', `/api/admin/archives/${archive.name}/restore`);
    expect(restored.status).toBe(200);
    expect((await t.items()).map((i) => i.name)).toEqual(['Station']);
    const files = await body(t.call('GET', `${c}/attachments?target=item&targetId=${item.id}`));
    expect(files.items).toHaveLength(1);
    expect((await t.call('GET', `${c}/attachments/${up.attachment.id}/file`)).status).toBe(200);

    const list = await body(t.call('GET', '/api/admin/archives'));
    expect(list.archives.map((a: { name: string }) => a.name.split('-')[1])).toEqual(
      expect.arrayContaining(['manual', 'before']),
    );

    // Download, then restore that file by upload: the "before-restore" state comes back.
    const before = list.archives.find((a: { name: string }) => a.name.startsWith('railtally-before-restore-'));
    const zip = new Uint8Array(await (await t.call('GET', `/api/admin/archives/${before.name}`)).arrayBuffer());
    const byUpload = await fetch(`${t.server.url}/api/admin/restore`, {
      method: 'POST',
      headers: { cookie: t.cookie, origin: t.origin, 'content-type': 'application/zip' },
      body: zip,
    });
    // The session lives in the database, and the before-restore copy still has it.
    expect(byUpload.status).toBe(200);
    expect((await t.items()).map((i) => i.name).sort()).toEqual(['Added later', 'Station']);
  });

  it('brings back no sign-in, token or invite link taken away since the archive (pre-beta review)', async () => {
    const t = await running();
    const c = `/api/collections/${t.collection.id}`;
    const token = async () =>
      (await body(t.call('POST', '/api/tokens', { name: 'Claude', scope: 'read' }))) as {
        id: string;
        token: string;
      };
    const kept = await token();
    const revoked = await token();
    const invite = async () => (await body(t.call('POST', `${c}/invites`, { role: 'viewer' }))) as { id: string };
    const keptInvite = await invite();
    const revokedInvite = await invite();
    // A second browser, signed out after the archive.
    const login = await fetch(`${t.server.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.origin },
      body: JSON.stringify({ username: 'admin', password: 'a long enough password' }),
    });
    const other = (login.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
    const made = await body(t.call('POST', '/api/admin/archives'));

    await t.call('DELETE', `/api/tokens/${revoked.id}`);
    await t.call('DELETE', `${c}/invites/${revokedInvite.id}`);
    await fetch(`${t.server.url}/api/auth/logout`, { method: 'POST', headers: { cookie: other, origin: t.origin } });
    // Signed in only after the archive: still signed in afterwards.
    const later = await fetch(`${t.server.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.origin },
      body: JSON.stringify({ username: 'admin', password: 'a long enough password' }),
    });
    const laterCookie = (later.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';

    expect((await t.call('POST', `/api/admin/archives/${made.name}/restore`)).status).toBe(200);
    const me = (cookie: string) => fetch(`${t.server.url}${c}/items`, { headers: { cookie } });
    expect((await me(t.cookie)).status).toBe(200);
    expect((await me(laterCookie)).status).toBe(200);
    expect((await me(other)).status).toBe(401);
    const asToken = (v: string) => fetch(`${t.server.url}${c}/items`, { headers: { authorization: `Bearer ${v}` } });
    expect((await asToken(kept.token)).status).toBe(200);
    expect((await asToken(revoked.token)).status).toBe(401);
    const db = t.server.db();
    if (!db) throw new Error('no database');
    const revokedAt = (id: string) =>
      (db.$client.prepare('select revoked_at as r from invites where id = ?').get(id) as { r: number | null }).r;
    expect(revokedAt(keptInvite.id)).toBeNull();
    expect(revokedAt(revokedInvite.id)).not.toBeNull();
  });

  it('refuses a restore that would leave no administrator able to sign in, and changes nothing (pre-beta review)', async () => {
    const t = await running();
    const c = `/api/collections/${t.collection.id}`;
    // Like a Windows app set to open without signing in: the administrator has no password.
    // Opening without signing in isn't on for this kind of install, so nobody could get in.
    const db = t.server.db();
    if (!db) throw new Error('no database');
    db.$client.prepare('delete from user_identities').run();
    const made = await body(t.call('POST', '/api/admin/archives'));
    await t.call('POST', `${c}/items`, { category: 'structure', name: 'Added later' });

    const refused = await t.call('POST', `/api/admin/archives/${made.name}/restore`);
    expect(refused.status).toBe(400);
    expect(await body(refused)).toMatchObject({
      error: 'archive_failed',
      messageKey: 'server.archives.noAdminCanSignIn',
    });
    expect((await t.items()).map((i) => i.name)).toEqual(['Added later']);
    const names = (await body(t.call('GET', '/api/admin/archives'))).archives.map((a: { name: string }) => a.name);
    expect(names.some((n: string) => n.startsWith('railtally-before-restore-'))).toBe(false);

    // With "open without signing in" on for this kind of install, the same administrator can get in.
    const admin = db.$client.prepare('select id from users').get() as { id: string };
    setInstallSetting(db, 'signin.open_as', { userId: admin.id, scope: 'network' });
    const allowed = await body(t.call('POST', '/api/admin/archives'));
    expect((await t.call('POST', `/api/admin/archives/${allowed.name}/restore`)).status).toBe(200);
  });

  it('refuses archives with unexpected files, from another app, or from a newer version', async () => {
    const t = await running();
    const upload = (bytes: Uint8Array) =>
      fetch(`${t.server.url}/api/admin/restore`, {
        method: 'POST',
        headers: { cookie: t.cookie, origin: t.origin, 'content-type': 'application/zip' },
        body: bytes,
      });
    const evil = zipSync({ 'manifest.json': strToU8('{"app":"RailTally"}'), '../../evil.txt': strToU8('x') });
    expect(await body(upload(evil))).toMatchObject({ error: 'archive_failed' });
    const other = zipSync({ 'manifest.json': strToU8('{"app":"Other"}'), 'railtally.sqlite': strToU8('x') });
    expect((await upload(other)).status).toBe(400);
    expect((await upload(strToU8('not a zip'))).status).toBe(400);
    // A manifest that isn't an object says so instead of crashing (TS-4).
    for (const odd of ['null', '[]', '"RailTally"']) {
      const res = await upload(zipSync({ 'manifest.json': strToU8(odd), 'railtally.sqlite': strToU8('x') }));
      expect(res.status).toBe(400);
      expect((await body(res)).message).toBe("That file isn't a RailTally archive.");
    }

    // Newer version: an archive whose database has an extra migration recorded.
    const made = await body(t.call('POST', '/api/admin/archives'));
    const folder = (await body(t.call('GET', '/api/admin/archives'))).folder as string;
    const real = readFileSync(join(folder, made.name));
    const { unzipSync } = await import('fflate');
    const files = unzipSync(new Uint8Array(real));
    const dbPath = join(folder, 'patched.sqlite');
    writeFileSync(dbPath, files['railtally.sqlite'] as Uint8Array);
    const { default: Database } = await import('better-sqlite3');
    const raw = new Database(dbPath);
    raw.prepare('insert into __drizzle_migrations (hash, created_at) values (?, ?)').run('future', Date.now() + 1e9);
    raw.close();
    const newer = zipSync({ ...files, 'railtally.sqlite': new Uint8Array(readFileSync(dbPath)) });
    const res = await body(upload(newer));
    expect(res.message).toMatch(/newer RailTally/);
    // Nothing was replaced by the refused restores.
    expect((await t.call('GET', '/healthz')).status).toBe(200);
  });

  it('is for the administrator only, and validates the schedule', async () => {
    const t = await running();
    const bad = await t.call('PUT', '/api/admin/archives/schedule', {
      mode: 'hourly',
      everyDays: 1,
      time: '03:00',
      keep: 7,
      folder: null,
    });
    expect(bad.status).toBe(400);
    const ok = await body(
      t.call('PUT', '/api/admin/archives/schedule', {
        mode: 'custom',
        everyDays: 3,
        time: '02:30',
        keep: 5,
        folder: null,
      }),
    );
    expect(ok.schedule).toMatchObject({ mode: 'custom', everyDays: 3 });
    expect(typeof ok.nextRun).toBe('number');
    const unwritable = await t.call('PUT', '/api/admin/archives/schedule', {
      mode: 'daily',
      everyDays: 1,
      time: '03:00',
      keep: 7,
      folder: join(t.config.dataDir, 'railtally.sqlite', 'sub'),
    });
    expect(unwritable.status).toBe(400);
    expect((await fetch(`${t.server.url}/api/admin/archives`)).status).toBe(401);
  });

  it('checks the whole schedule before touching the disk (TS-3)', async () => {
    const t = await running();
    const folder = join(t.config.dataDir, 'never-made');
    const bogus = await t.call('PUT', '/api/admin/archives/schedule', {
      mode: 'bogus',
      everyDays: 1,
      time: '03:00',
      keep: 7,
      folder,
    });
    expect(bogus.status).toBe(400);
    expect(existsSync(folder)).toBe(false);
    const notText = await t.call('PUT', '/api/admin/archives/schedule', {
      mode: 'daily',
      everyDays: 1,
      time: '03:00',
      keep: 7,
      folder: 5,
    });
    expect(notText.status).toBe(400);
    expect((await body(notText)).error).toBe('validation_failed');
  });
});

describe('reset', () => {
  it('needs the typed phrase, keeps an archive to undo it, and goes back to first-run setup', async () => {
    const t = await running();
    const c = `/api/collections/${t.collection.id}`;
    await body(t.call('POST', `${c}/items`, { category: 'structure', name: 'Station' }));
    expect((await t.call('POST', '/api/admin/reset', { keepBackups: true, confirm: 'yes' })).status).toBe(400);
    expect((await t.call('POST', '/api/admin/reset', { confirm: 'DELETE EVERYTHING' })).status).toBe(400);

    // A file the database lists but the folder lacks: the safety copy goes ahead and says so
    // (follow-up review of 2026-12-09 #10).
    const { openDatabase } = await import('@railtally/db');
    const { registerAttachment } = await import('@railtally/core');
    const side = openDatabase(t.config.dbPath);
    registerAttachment(
      side,
      { collectionId: t.collection.id, actor: { kind: 'system' } },
      {
        sha256: 'e'.repeat(64),
        sizeBytes: 4,
        mimeType: 'application/pdf',
        originalFilename: 'gone.pdf',
        widthPx: null,
        heightPx: null,
        hasThumbnail: false,
        metadataStripped: false,
      },
    );
    side.$client.close();

    const done = await body(t.call('POST', '/api/admin/reset', { keepBackups: true, confirm: 'DELETE EVERYTHING' }));
    expect(done.archive).toMatch(/^railtally-before-reset-/);
    expect(done.missingFiles).toBe(1);
    // Everyone is signed out and the install is empty again, with setup open.
    expect((await t.call('GET', '/api/me')).status).toBe(401);
    const status = await body(fetch(`${t.server.url}/api/auth/status`));
    expect(status).toMatchObject({ setupRequired: true, setup: { windowOpen: true } });
    expect(readdirSync(join(t.config.dataDir, 'archives')).some((n) => n.startsWith('railtally-before-reset-'))).toBe(
      true,
    );
  });

  it('is never allowed with an API token (MCP), not even an admin token with full write', async () => {
    const t = await running();
    const made = await body(t.call('POST', '/api/tokens', { name: 'MCP', scope: 'write' }));
    expect(typeof made.token).toBe('string');
    const res = await fetch(`${t.server.url}/api/admin/reset`, {
      method: 'POST',
      headers: { authorization: `Bearer ${made.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ keepBackups: false, confirm: 'DELETE EVERYTHING' }),
    });
    expect(res.status).toBe(403);
    // Nothing was deleted.
    expect((await t.call('GET', '/api/me')).status).toBe(200);
  });

  it('can delete the backups too, and is for the administrator only', async () => {
    const t = await running();
    await body(t.call('POST', '/api/admin/archives'));
    await body(t.call('POST', '/api/admin/reset', { keepBackups: false, confirm: 'DELETE EVERYTHING' }));
    expect(readdirSync(join(t.config.dataDir, 'archives')).filter((n) => n.endsWith('.zip'))).toEqual([]);
    expect(
      (await t.call('POST', '/api/admin/reset', { keepBackups: false, confirm: 'DELETE EVERYTHING' })).status,
    ).toBe(401);
  });
});

describe('scheduled archives', () => {
  it('runs when due, keeps only the newest N, and skips when off', async () => {
    const { createArchiveService } = await import('../src/archive-service.ts');
    const { openDatabase, runMigrations } = await import('@railtally/db');
    const { setInstallSetting } = await import('@railtally/core');
    const config = tempConfig();
    const db = openDatabase(config.dbPath);
    runMigrations(db, { backupDir: null });
    cleanups.push(() => {
      db.$client.close();
    });
    const svc = createArchiveService({
      dataDir: config.dataDir,
      dbPath: config.dbPath,
      attachmentsDir: config.attachmentsDir,
      backupDir: config.backupDir,
      version: 'test',
      log: silentLogger,
      getDb: () => db,
      reopen: async (swap) => swap(),
      afterReset: () => undefined,
    });
    setInstallSetting(db, 'archive.schedule', { mode: 'daily', everyDays: 1, time: '00:00', keep: 2, folder: null });
    const day = 24 * 60 * 60 * 1000;
    const start = new Date('2026-12-01T12:00:00').getTime();
    for (let d = 0; d < 4; d++) {
      expect(await svc.tick(start + d * day)).not.toBeNull();
      await new Promise((r) => setTimeout(r, 1100)); // archive names have one-second resolution
    }
    expect(await svc.tick(start + 3 * day + 60_000)).toBeNull(); // not due again yet
    const scheduled = readdirSync(join(config.dataDir, 'archives')).filter((n) => n.startsWith('railtally-scheduled-'));
    expect(scheduled).toHaveLength(2);
    setInstallSetting(db, 'archive.schedule', { mode: 'off', everyDays: 1, time: '00:00', keep: 2, folder: null });
    expect(await svc.tick(start + 10 * day)).toBeNull();
  }, 20_000);

  it('remembers a failed scheduled archive for Settings → Backups, until one works', async () => {
    const { createArchiveService } = await import('../src/archive-service.ts');
    const { openDatabase, runMigrations } = await import('@railtally/db');
    const { setInstallSetting } = await import('@railtally/core');
    const config = tempConfig();
    const db = openDatabase(config.dbPath);
    runMigrations(db, { backupDir: null });
    let current = db;
    cleanups.push(() => {
      db.$client.close();
    });
    const svc = createArchiveService({
      dataDir: config.dataDir,
      dbPath: config.dbPath,
      attachmentsDir: config.attachmentsDir,
      backupDir: config.backupDir,
      version: 'test',
      log: silentLogger,
      getDb: () => current,
      reopen: async (swap) => swap(),
      afterReset: () => undefined,
    });
    // A file where the archive folder should be: writing there fails.
    const blocked = join(config.dataDir, 'not-a-folder');
    writeFileSync(blocked, 'x');
    setInstallSetting(db, 'archive.schedule', { mode: 'daily', everyDays: 1, time: '00:00', keep: 2, folder: blocked });
    const day = 24 * 60 * 60 * 1000;
    const start = new Date('2026-12-01T12:00:00').getTime();
    expect(svc.lastFailure()).toBeNull();
    expect(await svc.tick(start)).toBeNull();
    expect(svc.lastFailure()).toMatchObject({ at: start });
    expect(svc.lastFailure()?.message).toBeTruthy();
    setInstallSetting(db, 'archive.schedule', { mode: 'daily', everyDays: 1, time: '00:00', keep: 2, folder: null });
    expect(await svc.tick(start + day)).not.toBeNull();
    expect(svc.lastFailure()).toBeNull();

    // A full disk: saving the status fails too, but the notice still shows (from memory).
    setInstallSetting(db, 'archive.schedule', { mode: 'daily', everyDays: 1, time: '00:00', keep: 2, folder: blocked });
    const core = await import('@railtally/core');
    const spy = vi.spyOn(core, 'setInstallSetting').mockImplementation(() => {
      throw new Error('SQLITE_FULL');
    });
    try {
      expect(await svc.tick(start + 2 * day)).toBeNull();
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    expect(svc.lastFailure()).toMatchObject({ at: start + 2 * day });
    // And it waits for the next scheduled time rather than retrying every few minutes.
    expect(svc.nextRun()).toBeGreaterThan(start + 2 * day + 60 * 60 * 1000);
    expect(await svc.tick(start + 2 * day + 10 * 60 * 1000)).toBeNull();

    // After a restore or reset (another database), that database's own status counts.
    const other = openDatabase(tempConfig().dbPath);
    runMigrations(other, { backupDir: null });
    cleanups.push(() => {
      other.$client.close();
    });
    current = other;
    expect(svc.lastFailure()).toBeNull();
  }, 20_000);
});

describe('restore safety (Codex review #1, #17)', () => {
  it('refuses an archive whose database would fail at startup, before replacing anything', async () => {
    const t = await running();
    await body(t.call('POST', `/api/collections/${t.collection.id}/items`, { category: 'structure', name: 'Kept' }));
    const made = await body(t.call('POST', '/api/admin/archives'));
    const folder = (await body(t.call('GET', '/api/admin/archives'))).folder as string;
    const { unzipSync } = await import('fflate');
    const files = unzipSync(new Uint8Array(readFileSync(join(folder, made.name))));
    const dbPath = join(folder, 'broken.sqlite');
    writeFileSync(dbPath, files['railtally.sqlite'] as Uint8Array);
    const { default: Database } = await import('better-sqlite3');
    const raw = new Database(dbPath);
    // A reference to a user that isn't there: the startup check would refuse this database.
    raw.pragma('foreign_keys = OFF');
    raw.prepare("update collections set created_by = 'no-such-user'").run();
    raw.close();
    const broken = zipSync({ ...files, 'railtally.sqlite': new Uint8Array(readFileSync(dbPath)) });
    const res = await fetch(`${t.server.url}/api/admin/restore`, {
      method: 'POST',
      headers: { cookie: t.cookie, origin: t.origin, 'content-type': 'application/zip' },
      body: broken,
    });
    expect(res.status).toBe(400);
    const refused = await body(res);
    expect(refused.message).toMatch(/brought up to date/);
    expect(refused.messageKey).toBe('server.archives.cannotUpdate');
    expect((await t.call('GET', '/healthz')).status).toBe(200);
    expect((await t.items()).map((i) => i.name)).toEqual(['Kept']);
    // Refused before the before-restore archive was written.
    const names = (await body(t.call('GET', '/api/admin/archives'))).archives.map((a: { name: string }) => a.name);
    expect(names.some((n: string) => n.includes('before-restore'))).toBe(false);
  });

  it('puts the previous database back when the restored one will not open', async () => {
    const { createArchiveService, ReopenFailed } = await import('../src/archive-service.ts');
    const { openDatabase, runMigrations } = await import('@railtally/db');
    const config = tempConfig();
    let db: ReturnType<typeof openDatabase> | null = openDatabase(config.dbPath);
    runMigrations(db, { backupDir: null });
    db.$client.prepare("insert into users (id, display_name, created_at, updated_at) values ('u1', 'old', 1, 1)").run();
    cleanups.push(() => {
      db?.$client.close();
    });
    const svc = createArchiveService({
      dataDir: config.dataDir,
      dbPath: config.dbPath,
      attachmentsDir: config.attachmentsDir,
      backupDir: config.backupDir,
      version: 'test',
      log: silentLogger,
      getDb: () => db,
      afterReset: () => undefined,
      reopen: async (swap, beforeClose) => {
        if (db) beforeClose?.(db);
        db?.$client.close();
        db = null;
        await swap();
        const opened = openDatabase(config.dbPath);
        const users = opened.$client.prepare('select display_name as name from users').all() as { name: string }[];
        // Pretend the restored database (it has no 'old' user) fails to open.
        if (!users.some((u) => u.name === 'old')) {
          opened.$client.close();
          throw new ReopenFailed(new Error('simulated'));
        }
        db = opened;
      },
    });
    // An archive of a different, empty install.
    const other = tempConfig();
    const otherDb = openDatabase(other.dbPath);
    runMigrations(otherDb, { backupDir: null });
    const { createArchive } = await import('../src/archive.ts');
    const made = await createArchive(otherDb, {
      attachmentsDir: other.attachmentsDir,
      folder: join(other.dataDir, 'archives'),
      label: 'manual',
      version: 'test',
    });
    otherDb.$client.close();
    await expect(svc.restore(join(other.dataDir, 'archives', made.name))).rejects.toThrow(/previous data is back/);
    const after = db as ReturnType<typeof openDatabase> | null;
    expect(after?.$client.prepare('select display_name as name from users').all()).toEqual([{ name: 'old' }]);
    expect(readdirSync(config.dataDir).filter((n) => n.includes('before-restore-'))).toEqual([]);
  });

  it('stops a chunked upload (no Content-Length) at the size limit', async () => {
    const t = await running({ maxRestoreBytes: 1024 * 1024 });
    const chunk = new Uint8Array(64 * 1024);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 4 * 1024 * 1024) return controller.close();
        sent += chunk.length;
        controller.enqueue(chunk);
      },
    });
    const res = await fetch(`${t.server.url}/api/admin/restore`, {
      method: 'POST',
      headers: { cookie: t.cookie, origin: t.origin, 'content-type': 'application/zip' },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect(res.status).toBe(413);
    expect(readdirSync(join(t.config.dataDir, 'tmp'))).toEqual([]);
  });
});

describe('restoring a damaged archive (L2 review E4)', () => {
  it('stops when the archive unpacks to far more than its size', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-bomb-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    // ~200 MB of zeros that compress to a few hundred KB, written a chunk at a time.
    const zipPath = join(dir, 'bomb.zip');
    const parts: Uint8Array[] = [];
    const zip = new Zip((err, chunk) => {
      if (!err) parts.push(chunk);
    });
    const db = new ZipDeflate('railtally.sqlite', { level: 9 });
    zip.add(db);
    const mb = new Uint8Array(1024 * 1024);
    for (let i = 0; i < 200; i++) db.push(mb, i === 199);
    zip.end();
    writeFileSync(zipPath, Buffer.concat(parts));
    await expect(extractArchive(zipPath, join(dir, 'out'))).rejects.toThrow(/far more than its size/);
  }, 60_000);
});

describe('why an archive check failed', () => {
  it('says a full disk or failed write, not a damaged archive', () => {
    const damaged = 'server.archives.databaseDamaged' as const;
    expect(checkFailure({ code: 'SQLITE_FULL' }, damaged)).toBe('server.archives.noSpace');
    expect(checkFailure({ code: 'SQLITE_IOERR_WRITE' }, damaged)).toBe('server.archives.noSpace');
    expect(checkFailure({ code: 'ENOSPC' }, 'server.archives.unreadable')).toBe('server.archives.noSpace');
    expect(checkFailure({ code: 'SQLITE_CORRUPT' }, damaged)).toBe(damaged);
    expect(checkFailure(new Error('x'), damaged)).toBe(damaged);
  });
});

describe('what goes in an archive', () => {
  it('only files the database refers to, not strays left on disk', async () => {
    const { openDatabase, runMigrations } = await import('@railtally/db');
    const { createArchive } = await import('../src/archive.ts');
    const { FileStore } = await import('../src/files/store.ts');
    const { registerAttachment } = await import('@railtally/core');
    const config = tempConfig();
    const db = openDatabase(config.dbPath);
    cleanups.push(() => {
      db.$client.close();
    });
    runMigrations(db, { backupDir: null });
    db.$client
      .prepare(
        "insert into collections (id, name, base_currency, created_at, updated_at) values ('0190a0b0-0000-7000-8000-000000000001', 'C', 'USD', 1, 1)",
      )
      .run();
    const store = new FileStore(config.attachmentsDir);
    const kept = createHash('sha256').update('kept').digest('hex');
    const stray = createHash('sha256').update('stray with CVs').digest('hex');
    (await store.put(kept, strToU8('kept'), null))();
    (await store.put(stray, strToU8('stray with CVs'), null))();
    registerAttachment(
      db,
      { collectionId: '0190a0b0-0000-7000-8000-000000000001', actor: { kind: 'system' } },
      {
        sha256: kept,
        sizeBytes: 4,
        mimeType: 'application/pdf',
        originalFilename: 'k.pdf',
        widthPx: null,
        heightPx: null,
        hasThumbnail: false,
        metadataStripped: false,
      },
    );
    const made = await createArchive(db, {
      attachmentsDir: config.attachmentsDir,
      folder: join(config.dataDir, 'archives'),
      label: 'manual',
      version: 'test',
    });
    const { unzipSync } = await import('fflate');
    const names = Object.keys(unzipSync(new Uint8Array(readFileSync(join(config.dataDir, 'archives', made.name)))));
    expect(names.some((n) => n.includes(kept))).toBe(true);
    expect(names.some((n) => n.includes(stray))).toBe(false);
  });

  it('leaves no snapshot behind when reading its file list fails', async () => {
    const { openDatabase, runMigrations } = await import('@railtally/db');
    const { createArchive } = await import('../src/archive.ts');
    const config = tempConfig();
    const db = openDatabase(config.dbPath);
    cleanups.push(() => {
      db.$client.close();
    });
    runMigrations(db, { backupDir: null });
    const folder = join(config.dataDir, 'archives');
    const prepare = db.$client.prepare.bind(db.$client);
    // A read that fails (a full disk, a damaged copy) once the snapshot is written.
    db.$client.prepare = ((source: string) => {
      if (source.includes('archived.attachments')) throw new Error('disk I/O error');
      return prepare(source);
    }) as typeof db.$client.prepare;
    await expect(
      createArchive(db, { attachmentsDir: config.attachmentsDir, folder, label: 'manual', version: 'test' }),
    ).rejects.toThrow('disk I/O error');
    expect(readdirSync(folder)).toEqual([]);
  });

  it('refuses to write an archive missing a file the database lists, except a safety copy (adversarial review 2026-12-09 #10)', async () => {
    const { openDatabase, runMigrations } = await import('@railtally/db');
    const { createArchive, missingOriginals } = await import('../src/archive.ts');
    const { FileStore } = await import('../src/files/store.ts');
    const { registerAttachment } = await import('@railtally/core');
    const { unzipSync } = await import('fflate');
    const config = tempConfig();
    const db = openDatabase(config.dbPath);
    cleanups.push(() => {
      db.$client.close();
    });
    runMigrations(db, { backupDir: null });
    const collectionId = '0190a0b0-0000-7000-8000-000000000001';
    db.$client
      .prepare(
        `insert into collections (id, name, base_currency, created_at, updated_at) values ('${collectionId}', 'C', 'USD', 1, 1)`,
      )
      .run();
    const store = new FileStore(config.attachmentsDir);
    // A real fingerprint: restore checks every file is the bytes its name says.
    const here = createHash('sha256').update('here').digest('hex');
    const gone = 'd'.repeat(64);
    (await store.put(here, strToU8('here'), null))();
    for (const sha of [here, gone]) {
      registerAttachment(
        db,
        { collectionId, actor: { kind: 'system' } },
        {
          sha256: sha,
          sizeBytes: 4,
          mimeType: 'application/pdf',
          originalFilename: `${sha.slice(0, 1)}.pdf`,
          widthPx: null,
          heightPx: null,
          hasThumbnail: false,
          metadataStripped: false,
        },
      );
    }
    const folder = join(config.dataDir, 'archives');
    const opts = { attachmentsDir: config.attachmentsDir, folder, label: 'manual', version: 'test' };
    await expect(createArchive(db, opts)).rejects.toMatchObject({
      key: 'server.archives.filesMissing',
      params: { count: 1, first: 'dddddddddddd' },
    });
    expect(readdirSync(folder)).toEqual([]);

    // The copy made before a restore or reset goes ahead and says what it lacks.
    const safety = await createArchive(db, { ...opts, label: 'before-restore', allowMissing: true });
    expect(safety.missingFiles).toBe(1);
    const zip = unzipSync(new Uint8Array(readFileSync(join(folder, safety.name))));
    expect(Object.keys(zip).some((n) => n.includes(here))).toBe(true);

    // And an unpacked archive can be checked for what it lacks.
    const dest = join(config.dataDir, 'unpacked');
    await extractArchive(join(folder, safety.name), dest);
    expect(await missingOriginals(dest)).toBe(1);
  });
});

describe('a restore cut off halfway (power cut, crash)', () => {
  const marker = (
    dataDir: string,
    phase: 'swapping' | 'swapped' | 'putting-back',
    extra: Record<string, unknown> = {},
  ) => {
    const m = {
      phase,
      asideDb: join(dataDir, 'railtally.sqlite.before-restore-1'),
      asideFiles: join(dataDir, 'attachments.before-restore-1'),
      hadFiles: true,
      work: join(dataDir, 'restore-1'),
      ...extra,
    };
    writeFileSync(join(dataDir, 'restore-in-progress.json'), JSON.stringify(m));
    return m;
  };

  it('undoes a swap cut short: the old database and files go back', async () => {
    const { recoverInterruptedRestore } = await import('../src/archive-service.ts');
    const config = tempConfig();
    const m = marker(config.dataDir, 'swapping');
    // Cut off after the restored database went in, before its files did.
    writeFileSync(m.asideDb, 'old database');
    writeFileSync(config.dbPath, 'restored database');
    mkdirSync(m.asideFiles, { recursive: true });
    writeFileSync(join(m.asideFiles, 'old.txt'), 'old');
    mkdirSync(m.work, { recursive: true });
    const pending = await recoverInterruptedRestore({ ...config, log: silentLogger });
    expect(pending).toBeNull();
    expect(readFileSync(config.dbPath, 'utf8')).toBe('old database');
    expect(readdirSync(config.attachmentsDir)).toEqual(['old.txt']);
    expect(readdirSync(config.dataDir).sort()).toEqual(['attachments', 'railtally.sqlite']);

    // Stopped while putting back: the database was back, its files not yet. Finished, not
    // mistaken for a completed restore (which would delete the old files).
    const half = tempConfig();
    const hm = marker(half.dataDir, 'putting-back');
    writeFileSync(half.dbPath, 'old database');
    mkdirSync(half.attachmentsDir, { recursive: true });
    writeFileSync(join(half.attachmentsDir, 'restored.txt'), 'restored');
    mkdirSync(hm.asideFiles, { recursive: true });
    writeFileSync(join(hm.asideFiles, 'old.txt'), 'old');
    expect(await recoverInterruptedRestore({ ...half, log: silentLogger })).toBeNull();
    expect(readFileSync(half.dbPath, 'utf8')).toBe('old database');
    expect(readdirSync(half.attachmentsDir)).toEqual(['old.txt']);
  });

  it('undoes a "finished" swap whose database is missing, rather than starting empty', async () => {
    const { recoverInterruptedRestore } = await import('../src/archive-service.ts');
    const config = tempConfig();
    const m = marker(config.dataDir, 'swapped');
    writeFileSync(m.asideDb, 'old database');
    expect(await recoverInterruptedRestore({ ...config, log: silentLogger })).toBeNull();
    expect(readFileSync(config.dbPath, 'utf8')).toBe('old database');
  });

  it("doesn't start on a damaged marker: guessing could open the wrong data", async () => {
    const config = tempConfig();
    writeFileSync(join(config.dataDir, 'restore-in-progress.json'), '{"phase": "swa');
    const server = await startServer(config, { log: silentLogger, seed: null });
    cleanups.push(() => server.close());
    expect(server.health().status).toBe('failed');
    expect(existsSync(config.dbPath)).toBe(false); // no empty database made meanwhile
  });

  it('keeps a finished swap whose database opens, and undoes one that will not, at startup', async () => {
    const { openDatabase, runMigrations } = await import('@railtally/db');
    // Finished swap, the restored database is fine: kept, the old one is tidied away.
    const good = tempConfig();
    const gm = marker(good.dataDir, 'swapped');
    const restored = openDatabase(good.dbPath);
    runMigrations(restored, { backupDir: null });
    restored.$client.close();
    writeFileSync(gm.asideDb, 'old database');
    mkdirSync(good.attachmentsDir, { recursive: true });
    // What the replaced data left for later goes, as after a restore that wasn't cut off.
    const giveAway = join(good.dataDir, 'tmp', 'give-away');
    mkdirSync(giveAway, { recursive: true });
    writeFileSync(join(giveAway, 'old.zip'), 'x');
    const first = await startServer(good, { log: silentLogger, seed: null });
    cleanups.push(() => first.close());
    expect(first.health().status).toBe('ready');
    expect(existsSync(gm.asideDb)).toBe(false);
    expect(existsSync(giveAway)).toBe(false);
    expect(existsSync(join(good.dataDir, 'restore-in-progress.json'))).toBe(false);

    // Finished swap, but the restored database won't open: the old one goes back.
    const bad = tempConfig();
    const bm = marker(bad.dataDir, 'swapped');
    const old = openDatabase(bm.asideDb);
    runMigrations(old, { backupDir: null });
    old.$client
      .prepare("insert into users (id, display_name, created_at, updated_at) values ('u1', 'old', 1, 1)")
      .run();
    old.$client.close();
    writeFileSync(bad.dbPath, 'not a database at all');
    mkdirSync(bad.attachmentsDir, { recursive: true });
    const second = await startServer(bad, { log: silentLogger, seed: null });
    cleanups.push(() => second.close());
    expect(second.health().status).toBe('ready');
    const check = openDatabase(bad.dbPath);
    expect(check.$client.prepare('select display_name as name from users').all()).toEqual([{ name: 'old' }]);
    check.$client.close();
    expect(existsSync(join(bad.dataDir, 'restore-in-progress.json'))).toBe(false);
  });
});

describe('backup and restore hardening (Codex adversarial review 2026-12-09, batch 3)', () => {
  const work = () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-b3-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  };
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  const at = (s: string) => `attachments/${s.slice(0, 2)}/${s.slice(2, 4)}/${s}`;

  it('refuses a restore whose photo or file is not the bytes its name says, and changes nothing', async () => {
    const t = await running();
    const made = await body(t.call('POST', '/api/admin/archives'));
    const folder = (await body(t.call('GET', '/api/admin/archives'))).folder as string;
    const { unzipSync } = await import('fflate');
    const files = unzipSync(new Uint8Array(readFileSync(join(folder, made.name))));
    const name = sha('the real receipt');
    const swapped = zipSync({ ...files, [at(name)]: strToU8('something else') });
    const res = await fetch(`${t.server.url}/api/admin/restore`, {
      method: 'POST',
      headers: { cookie: t.cookie, origin: t.origin, 'content-type': 'application/zip' },
      body: swapped,
    });
    expect(res.status).toBe(400);
    expect((await body(res)).message).toMatch(/isn't what its name says/);
    expect((await t.call('GET', '/healthz')).status).toBe(200);
    // A file that is what it says goes through.
    const fine = zipSync({ ...files, [at(name)]: strToU8('the real receipt') });
    const dir = work();
    writeFileSync(join(dir, 'fine.zip'), fine);
    await expect(extractArchive(join(dir, 'fine.zip'), join(dir, 'out'))).resolves.toMatchObject({ app: 'RailTally' });
  });

  it('refuses an archive naming the same file twice, one cut off, or a huge manifest', async () => {
    const dir = work();
    const base = { 'manifest.json': strToU8('{"app":"RailTally"}'), 'railtally.sqlite': strToU8('x') };
    // Two entries with one name (fflate's zipSync can't, so the second is written by hand).
    const parts: Uint8Array[] = [];
    const zip = new Zip((err, chunk) => {
      if (!err) parts.push(chunk);
    });
    for (const n of ['manifest.json', 'manifest.json']) {
      const f = new ZipDeflate(n);
      zip.add(f);
      f.push(strToU8('{"app":"RailTally"}'), true);
    }
    zip.end();
    writeFileSync(join(dir, 'twice.zip'), Buffer.concat(parts));
    await expect(extractArchive(join(dir, 'twice.zip'), join(dir, 'a'))).rejects.toMatchObject({
      key: 'server.archives.unreadable',
    });
    const whole = zipSync(base);
    writeFileSync(join(dir, 'cut.zip'), whole.subarray(0, 40));
    await expect(extractArchive(join(dir, 'cut.zip'), join(dir, 'b'))).rejects.toBeInstanceOf(Error);
    writeFileSync(
      join(dir, 'manifest.zip'),
      zipSync({ ...base, 'manifest.json': new Uint8Array(2 * 1024 * 1024).fill(32) }),
    );
    await expect(extractArchive(join(dir, 'manifest.zip'), join(dir, 'c'))).rejects.toMatchObject({
      key: 'server.archives.unpacksTooBig',
    });
    // Every file was closed, so the half-unpacked folders can be deleted.
    for (const sub of ['a', 'b', 'c']) rmSync(join(dir, sub), { recursive: true, force: true });
  });

  it('stops when the disk has too little room for what the archive unpacks to', async () => {
    const dir = work();
    writeFileSync(
      join(dir, 'big.zip'),
      zipSync({ 'manifest.json': strToU8('{"app":"RailTally"}'), 'railtally.sqlite': new Uint8Array(4 * 1024 * 1024) }),
    );
    await expect(
      extractArchive(join(dir, 'big.zip'), join(dir, 'out'), { freeBytes: 101 * 1024 * 1024 }),
    ).rejects.toMatchObject({ key: 'server.archives.notEnoughSpace' });
  });

  it('never replaces an archive written in the same second', async () => {
    const { openDatabase, runMigrations } = await import('@railtally/db');
    const { createArchive, listArchives } = await import('../src/archive.ts');
    const config = tempConfig();
    const db = openDatabase(config.dbPath);
    cleanups.push(() => {
      db.$client.close();
    });
    runMigrations(db, { backupDir: null });
    const folder = join(config.dataDir, 'archives');
    const opts = { attachmentsDir: config.attachmentsDir, folder, label: 'before-restore', version: 'test' };
    vi.useFakeTimers({ now: new Date('2026-12-09T10:00:00Z'), toFake: ['Date'] });
    try {
      const a = await createArchive(db, opts);
      const b = await createArchive(db, opts);
      const c = await createArchive(db, opts);
      expect([a.name, b.name, c.name]).toEqual([
        'railtally-before-restore-20261209-100000.zip',
        'railtally-before-restore-20261209-100000-2.zip',
        'railtally-before-restore-20261209-100000-3.zip',
      ]);
    } finally {
      vi.useRealTimers();
    }
    expect((await listArchives(folder)).map((x) => x.name).sort()).toHaveLength(3);
    expect(readdirSync(folder).filter((n) => n.endsWith('.part'))).toEqual([]);
  });

  it('never writes an archive the restore would refuse: a file damaged on disk is set aside (Codex adversarial review of 8689d25)', async () => {
    const { openDatabase, runMigrations } = await import('@railtally/db');
    const { createArchive } = await import('../src/archive.ts');
    const { FileStore } = await import('../src/files/store.ts');
    const { registerAttachment } = await import('@railtally/core');
    const config = tempConfig();
    const db = openDatabase(config.dbPath);
    cleanups.push(() => {
      db.$client.close();
    });
    runMigrations(db, { backupDir: null });
    const collectionId = '0190a0b0-0000-7000-8000-000000000002';
    db.$client
      .prepare(
        `insert into collections (id, name, base_currency, created_at, updated_at) values ('${collectionId}', 'C', 'USD', 1, 1)`,
      )
      .run();
    const store = new FileStore(config.attachmentsDir);
    const good = sha('good');
    const bad = sha('bad');
    (await store.put(good, strToU8('good'), null))();
    (await store.put(bad, strToU8('bad'), null))();
    for (const s of [good, bad]) {
      registerAttachment(
        db,
        { collectionId, actor: { kind: 'system' } },
        {
          sha256: s,
          sizeBytes: 4,
          mimeType: 'application/pdf',
          originalFilename: 'f.pdf',
          widthPx: null,
          heightPx: null,
          hasThumbnail: false,
          metadataStripped: false,
        },
      );
    }
    writeFileSync(store.filePath(bad), 'rot'); // damaged on disk
    const folder = join(config.dataDir, 'archives');
    const opts = { attachmentsDir: config.attachmentsDir, folder, label: 'manual', version: 'test' };
    await expect(createArchive(db, opts)).rejects.toMatchObject({ key: 'server.archives.fileDamagedOnDisk' });
    // Nothing half-written stays behind: the zip stream was closed and its part file deleted.
    expect(readdirSync(folder)).toEqual([]);
    // Set aside, not deleted: it now counts as missing.
    expect(existsSync(store.filePath(bad))).toBe(false);
    const dir = join(config.attachmentsDir, bad.slice(0, 2), bad.slice(2, 4));
    expect(readdirSync(dir).some((n) => n.startsWith(`${bad}.damaged-`))).toBe(true);

    // Put back damaged again: a safety copy leaves it out, lists it, and restores fine.
    writeFileSync(store.filePath(bad), 'rot');
    const safety = await createArchive(db, { ...opts, label: 'before-restore', allowMissing: true });
    expect(safety.missingFiles).toBe(1);
    await expect(extractArchive(join(folder, safety.name), join(config.dataDir, 'out'))).resolves.toMatchObject({
      missingFiles: [bad],
      missingCount: 1,
    });
  });

  it('keeps the manifest small enough to restore however many files are missing', async () => {
    const { openDatabase, runMigrations } = await import('@railtally/db');
    const { createArchive, MANIFEST_LISTS_AT_MOST, MAX_MANIFEST_BYTES } = await import('../src/archive.ts');
    // A listed file takes about 70 bytes of manifest (64 hex digits, quotes, comma, indent).
    expect(MANIFEST_LISTS_AT_MOST * 80).toBeLessThan(MAX_MANIFEST_BYTES);
    const config = tempConfig();
    const db = openDatabase(config.dbPath);
    cleanups.push(() => {
      db.$client.close();
    });
    runMigrations(db, { backupDir: null });
    const collectionId = '0190a0b0-0000-7000-8000-000000000003';
    db.$client
      .prepare(
        `insert into collections (id, name, base_currency, created_at, updated_at) values ('${collectionId}', 'C', 'USD', 1, 1)`,
      )
      .run();
    const insert = db.$client.prepare(
      `insert into attachments (id, collection_id, sha256, size_bytes, mime_type, has_thumbnail, metadata_stripped, created_at, updated_at)
       values (?, '${collectionId}', ?, 1, 'application/pdf', 0, 0, 1, 1)`,
    );
    const many = 30;
    db.$client.transaction(() => {
      for (let i = 0; i < many; i++) {
        insert.run(`0190a0b0-0000-7000-8000-${String(i).padStart(12, '0')}`, sha(`n${i}`));
      }
    })();
    const folder = join(config.dataDir, 'archives');
    const info = await createArchive(db, {
      attachmentsDir: config.attachmentsDir,
      folder,
      label: 'scheduled',
      version: 'test',
      allowMissing: true,
      listAtMost: 10,
    });
    expect(info.missingFiles).toBe(many);
    const manifest = await extractArchive(join(folder, info.name), join(config.dataDir, 'out'));
    expect(manifest.missingCount).toBe(many);
    expect(manifest.missingFiles).toHaveLength(10);
  });

  it('refuses a backup folder inside the attachments folder, which a restore or reset deletes', async () => {
    const { insideAttachments } = await import('../src/archive-service.ts');
    const dir = work();
    const att = join(dir, 'attachments');
    mkdirSync(att);
    expect(await insideAttachments(att, att)).toBe(true);
    expect(await insideAttachments(join(att, 'backups', 'new'), att)).toBe(true);
    expect(await insideAttachments(join(dir, 'attachments-backups'), att)).toBe(false);
    expect(await insideAttachments(join(dir, 'archives'), att)).toBe(false);
    if (process.platform === 'win32') expect(await insideAttachments(join(att.toUpperCase(), 'x'), att)).toBe(true);

    const t = await running();
    const res = await t.call('PUT', '/api/admin/archives/schedule', {
      mode: 'off',
      everyDays: 1,
      time: '03:00',
      keep: 5,
      folder: join(t.config.attachmentsDir, 'backups'),
    });
    expect(res.status).toBe(400);
    expect((await body(res)).message).toMatch(/inside RailTally's attachments folder/);
    expect(existsSync(join(t.config.attachmentsDir, 'backups'))).toBe(false);
  });
});
