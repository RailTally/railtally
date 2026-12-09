// Missing files (2026-12-09): finding photos and receipts the attachments folder lacks, getting
// them back from an archive, replacing them, or forgetting them; and archives with some missing.

import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../src/logger.ts';
import { startServer } from '../src/server.ts';
import { body, cleanups, runCleanups, tempConfig } from './helpers.ts';

afterEach(runCleanups);

const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.4\n% ${text}\n%%EOF\n`);

async function world() {
  const config = tempConfig();
  const server = await startServer(config, { log: silentLogger, seed: null });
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
  const call = (method: string, path: string, payload?: unknown) =>
    fetch(`${server.url}${path}`, {
      method,
      headers: { cookie, origin, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  const send = (path: string, form: FormData | Uint8Array, type?: string) =>
    fetch(`${server.url}${path}`, {
      method: 'POST',
      headers: { cookie, origin, ...(type ? { 'content-type': type } : {}) },
      body: form,
    });
  const c = `/api/collections/${collection.id}`;
  const item = await body(call('POST', `${c}/items`, { category: 'structure', name: 'Station' }));
  const form = new FormData();
  form.set('file', new File([pdf('receipt')], 'receipt.pdf'));
  form.set('target', 'item');
  form.set('targetId', item.id);
  const up = await body(send(`${c}/attachments`, form));
  const sha: string = up.attachment.sha256;
  const file = join(config.attachmentsDir, sha.slice(0, 2), sha.slice(2, 4), sha);
  const attached = async () =>
    (await body(call('GET', `${c}/attachments?target=item&targetId=${item.id}`))).items as {
      attachment: { sha256: string; id: string };
    }[];
  const missing = async () => (await body(call('GET', '/api/admin/missing-files'))).files as Record<string, unknown>[];
  return { server, config, call, send, c, item, up, sha, file, attached, missing };
}

describe('missing files', () => {
  it('lists a file the folder lacks with what uses it; manual archives refuse unless told to go ahead', async () => {
    const t = await world();
    expect(await t.missing()).toEqual([]);
    rmSync(t.file);
    expect(await t.missing()).toEqual([
      expect.objectContaining({
        attachmentId: t.up.attachment.id,
        collectionName: 'Trains',
        originalFilename: 'receipt.pdf',
        inTrash: false,
        uses: [{ target: 'item', targetId: t.item.id, label: 'Station', tag: 'invoice' }],
      }),
    ]);

    const refused = await t.call('POST', '/api/admin/archives');
    expect(refused.status).toBe(400);
    expect((await body(refused)).messageKey).toBe('server.archives.filesMissing');

    const made = await t.call('POST', '/api/admin/archives', { withoutMissing: true });
    expect(made.status).toBe(201);
    const archive = await body(made);
    expect(archive.missingFiles).toBe(1);
    const zip = unzipSync(new Uint8Array(readFileSync(join(t.config.dataDir, 'archives', archive.name))));
    const manifest = JSON.parse(new TextDecoder().decode(zip['manifest.json']));
    expect(manifest.missingFiles).toEqual([t.sha]);
  });

  it('puts a file back from a stored archive, checking its bytes', async () => {
    const t = await world();
    expect((await t.call('POST', '/api/admin/archives')).status).toBe(201);
    rmSync(t.file);
    expect(await body(t.call('POST', '/api/admin/missing-files/recover'))).toEqual({ recovered: 1, stillMissing: 0 });
    expect(readFileSync(t.file)).toEqual(Buffer.from(pdf('receipt')));
    expect(await t.missing()).toEqual([]);
  });

  it('never puts back a file whose bytes do not match its name (an altered archive)', async () => {
    const t = await world();
    rmSync(t.file);
    const entry = `attachments/${t.sha.slice(0, 2)}/${t.sha.slice(2, 4)}/${t.sha}`;
    const zip = zipSync({ [entry]: pdf('something else'), 'manifest.json': strToU8('{}') });
    const res = await t.send('/api/admin/missing-files/recover-upload', zip, 'application/zip');
    expect(await body(res)).toEqual({ recovered: 0, stillMissing: 1 });
    expect(existsSync(t.file)).toBe(false);
    // A file that isn't a zip at all is refused, not taken for an empty archive.
    const junk = await t.send('/api/admin/missing-files/recover-upload', strToU8('not a zip'), 'application/zip');
    expect(junk.status).toBe(400);
    // The real file in an uploaded zip goes back.
    const good = zipSync({ [entry]: pdf('receipt') });
    expect(await body(t.send('/api/admin/missing-files/recover-upload', good, 'application/zip'))).toEqual({
      recovered: 1,
      stillMissing: 0,
    });
  });

  it('replaces a missing file: the same one slots back in, another takes its place', async () => {
    const t = await world();
    rmSync(t.file);
    const replace = (bytes: Uint8Array<ArrayBuffer>) => {
      const form = new FormData();
      form.set('file', new File([bytes], 'again.pdf'));
      return t.send(`/api/admin/missing-files/${t.up.attachment.id}/replace`, form);
    };
    expect(await body(replace(pdf('receipt')))).toEqual({ exact: true });
    expect(existsSync(t.file)).toBe(true);
    expect(await t.missing()).toEqual([]);

    // Not missing any more: a replacement is refused.
    expect((await replace(pdf('newer scan'))).status).toBe(400);

    rmSync(t.file);
    expect(await body(replace(pdf('newer scan')))).toEqual({ exact: false });
    const [now] = await t.attached();
    expect(now?.attachment.id).toBe(t.up.attachment.id);
    expect(now?.attachment.sha256).not.toBe(t.sha);
    expect(await t.missing()).toEqual([]);
  });

  it('forgets a missing file and its links, never one that is there', async () => {
    const t = await world();
    const forget = (ids: string[]) => t.call('POST', '/api/admin/missing-files/forget', { ids });
    expect((await forget([t.up.attachment.id])).status).toBe(400);
    expect(await t.attached()).toHaveLength(1);

    rmSync(t.file);
    expect(await body(forget([t.up.attachment.id]))).toEqual({ forgotten: 1 });
    expect(await t.attached()).toEqual([]);
    expect(await t.missing()).toEqual([]);
    // Archives work again.
    expect((await t.call('POST', '/api/admin/archives')).status).toBe(201);
  });

  it('a scheduled archive goes ahead without missing files and lists them', async () => {
    const t = await world();
    const { createArchiveService } = await import('../src/archive-service.ts');
    const { setInstallSetting } = await import('@railtally/core');
    const db = t.server.db();
    if (!db) throw new Error('no database');
    const svc = createArchiveService({
      dataDir: t.config.dataDir,
      dbPath: t.config.dbPath,
      attachmentsDir: t.config.attachmentsDir,
      backupDir: t.config.backupDir,
      version: 'test',
      log: silentLogger,
      getDb: () => db,
      reopen: async (swap) => swap(),
      afterReset: () => undefined,
    });
    setInstallSetting(db, 'archive.schedule', { mode: 'daily', everyDays: 1, time: '00:00', keep: 2, folder: null });
    rmSync(t.file);
    const info = await svc.tick(new Date('2026-12-01T12:00:00').getTime());
    expect(info).toMatchObject({ missingFiles: 1 });
    expect(info?.name).toMatch(/^railtally-scheduled-/);
  });

  it('an incomplete scheduled archive never prunes the older ones (Codex adversarial review of 0287f2e)', async () => {
    const t = await world();
    const { createArchiveService } = await import('../src/archive-service.ts');
    const { setInstallSetting } = await import('@railtally/core');
    const db = t.server.db();
    if (!db) throw new Error('no database');
    const svc = createArchiveService({
      dataDir: t.config.dataDir,
      dbPath: t.config.dbPath,
      attachmentsDir: t.config.attachmentsDir,
      backupDir: t.config.backupDir,
      version: 'test',
      log: silentLogger,
      getDb: () => db,
      reopen: async (swap) => swap(),
      afterReset: () => undefined,
    });
    setInstallSetting(db, 'archive.schedule', { mode: 'daily', everyDays: 1, time: '00:00', keep: 1, folder: null });
    const day = 24 * 60 * 60 * 1000;
    const start = new Date('2026-12-01T12:00:00').getTime();
    const first = await svc.tick(start);
    expect(first?.missingFiles).toBeUndefined();
    await new Promise((r) => setTimeout(r, 1100)); // archive names have one-second resolution
    rmSync(t.file);
    await svc.tick(start + day);
    const names = readdirSync(join(t.config.dataDir, 'archives')).filter((n) => n.startsWith('railtally-scheduled-'));
    expect(names).toHaveLength(2);
    // And the kept one still gives the file back.
    expect((await svc.recover(undefined, { kind: 'system' })).recovered).toBe(1);
  });

  it('makes thumbnails afresh from the recovered photo, never from the archive', async () => {
    const t = await world();
    const c = t.c;
    const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#2e5e47' } })
      .jpeg()
      .toBuffer();
    const form = new FormData();
    form.set('file', new File([new Uint8Array(photo)], 'p.jpg'));
    form.set('target', 'item');
    form.set('targetId', t.item.id);
    const up = await body(t.send(`${c}/attachments`, form));
    const sha: string = up.attachment.sha256;
    const original = join(t.config.attachmentsDir, sha.slice(0, 2), sha.slice(2, 4), sha);
    const thumb = join(t.config.attachmentsDir, 'thumbs', sha.slice(0, 2), sha.slice(2, 4), `${sha}.webp`);
    const bytes = readFileSync(original);
    rmSync(original);
    rmSync(thumb);
    const entry = `${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`;
    const zip = zipSync({
      [`attachments/${entry}`]: new Uint8Array(bytes),
      [`attachments/thumbs/${entry}.webp`]: strToU8('not a thumbnail'),
    });
    expect(await body(t.send('/api/admin/missing-files/recover-upload', zip, 'application/zip'))).toEqual({
      recovered: 1,
      stillMissing: 0,
    });
    expect((await sharp(readFileSync(thumb)).metadata()).format).toBe('webp');
    // Its history says who put it back.
    const db = t.server.db();
    const audit = db?.$client
      .prepare("select actor_kind, changes from audit_log where target_id = ? and changes like '%restored%'")
      .all(up.attachment.id) as { actor_kind: string; changes: string }[];
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actor_kind).toBe('user');
  });

  it('keeps and records a file put back before the archive turned out damaged (Codex review of 266d9ed)', async () => {
    const t = await world();
    const bytes = readFileSync(t.file);
    rmSync(t.file);
    const sha: string = t.up.attachment.sha256;
    const good = zipSync({ [`attachments/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`]: new Uint8Array(bytes) });
    const other = zipSync({ 'database.sqlite': new Uint8Array(4096).fill(7) }, { level: 0 });
    // The good entry, then a second zip cut off halfway: the parser fails after the first file.
    const damaged = new Uint8Array([...good.subarray(0, good.length - 22), ...other.subarray(0, 200)]);
    const res = await t.send('/api/admin/missing-files/recover-upload', damaged, 'application/zip');
    expect(existsSync(t.file)).toBe(true);
    expect(res.status).toBe(200);
    const audit = t.server
      .db()
      ?.$client.prepare("select count(*) as n from audit_log where target_id = ? and changes like '%restored%'")
      .get(t.up.attachment.id);
    expect(audit).toEqual({ n: 1 });
  });

  it('forgets a list with the same id twice as one change', async () => {
    const t = await world();
    rmSync(t.file);
    const res = await t.call('POST', '/api/admin/missing-files/forget', {
      ids: [t.up.attachment.id, t.up.attachment.id],
    });
    expect(await body(res)).toEqual({ forgotten: 1 });
    expect(await t.attached()).toEqual([]);
  });

  it('is for administrators with a browser login only', async () => {
    const t = await world();
    const made = await body(t.call('POST', '/api/tokens', { name: 'MCP', scope: 'write' }));
    const res = await fetch(`${t.server.url}/api/admin/missing-files`, {
      headers: { authorization: `Bearer ${made.token}` },
    });
    expect(res.status).toBe(403);
  });
});
