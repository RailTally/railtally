import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerAttachment } from '@railtally/core';
import { importBatches } from '@railtally/db/schema';
import { unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStore } from '../src/files/store.ts';
import { ROSTER_JSON, removeStoredJmriCvs } from '../src/jmri-cleanup.ts';
import { silentLogger } from '../src/logger.ts';
import { cleanups, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../test-fixtures/jmri/${name}`, import.meta.url)));

describe('removing CVs older versions kept (rule 9)', () => {
  it('slims roster files an import used, deletes unused roster zips, and leaves OperationsPro files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-jmri-cleanup-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new FileStore(dir);
    const t = await ownerApp({ files: store });
    const ctx = { collectionId: t.collectionId, actor: { kind: 'system' as const } };
    const keep = async (bytes: Uint8Array, mimeType: string) => {
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      (await store.put(sha256, bytes, null))();
      return registerAttachment(t.db, ctx, {
        sha256,
        sizeBytes: bytes.length,
        mimeType,
        originalFilename: 'x',
        widthPx: null,
        heightPx: null,
        hasThumbnail: false,
        metadataStripped: false,
      });
    };
    const loco = fixture('roster/NS_911.xml');
    const imported = await keep(loco, 'application/xml');
    t.db
      .insert(importBatches)
      .values({ collectionId: t.collectionId, sourceKind: 'jmri_roster', sourceAttachmentId: imported.id })
      .run();
    const exportZip = await keep(
      zipSync({ 'roster/roster.xml': fixture('roster/roster.xml'), 'roster/NS_911.xml': loco }),
      'application/zip',
    );
    const ops = await keep(fixture('operations/OperationsCarRoster.xml'), 'application/xml');

    const result = await removeStoredJmriCvs(t.db, store, silentLogger);
    expect(result).toEqual({ converted: 1, removed: 1 });
    const rows = t.db.$client.prepare('select id, mime_type as m, sha256 from attachments').all() as {
      id: string;
      m: string;
      sha256: string;
    }[];
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(imported.id)?.m).toBe(ROSTER_JSON);
    const slim = String(await store.read(byId.get(imported.id)?.sha256 as string));
    expect(slim).not.toContain('CVvalue');
    expect(JSON.parse(slim).entries).toHaveLength(1);
    expect(byId.has(exportZip.id)).toBe(false);
    expect(await store.read(exportZip.sha256)).toBeNull();
    expect(await store.read(imported.sha256)).toBeNull();
    expect(byId.get(ops.id)?.m).toBe('application/xml');

    // Running again changes nothing.
    expect(await removeStoredJmriCvs(t.db, store, silentLogger)).toEqual({ converted: 0, removed: 0 });
  });

  it('handles two rosters that differ only in CVs, and slims a whole-profile OperationsPro zip', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-jmri-cleanup-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new FileStore(dir);
    const t = await ownerApp({ files: store });
    const ctx = { collectionId: t.collectionId, actor: { kind: 'system' as const } };
    const keep = async (bytes: Uint8Array, mimeType: string) => {
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      (await store.put(sha256, bytes, null))();
      return registerAttachment(t.db, ctx, {
        sha256,
        sizeBytes: bytes.length,
        mimeType,
        originalFilename: 'x',
        widthPx: null,
        heightPx: null,
        hasThumbnail: false,
        metadataStripped: false,
      });
    };
    const loco = fixture('roster/NS_911.xml');
    const other = new TextEncoder().encode(
      new TextDecoder().decode(loco).replace('<CVvalue name="2" value="3" />', '<CVvalue name="2" value="9" />'),
    );
    const first = await keep(loco, 'application/xml');
    const second = await keep(other, 'application/xml');
    for (const a of [first, second]) {
      t.db
        .insert(importBatches)
        .values({ collectionId: t.collectionId, sourceKind: 'jmri_roster', sourceAttachmentId: a.id })
        .run();
    }
    const profile = await keep(
      zipSync({
        'roster.xml': fixture('roster/roster.xml'),
        'roster/NS_911.xml': loco,
        'operations/OperationsCarRoster.xml': fixture('operations/OperationsCarRoster.xml'),
      }),
      'application/zip',
    );

    expect(await removeStoredJmriCvs(t.db, store, silentLogger)).toEqual({ converted: 3, removed: 0 });
    const slimSha = (
      t.db.$client.prepare('select sha256 from attachments where id = ?').get(profile.id) as { sha256: string }
    ).sha256;
    const slim = unzipSync(new Uint8Array((await store.read(slimSha)) as Buffer));
    expect(Object.keys(slim)).toEqual(['operations/OperationsCarRoster.xml']);
    // Slim already: a second run leaves everything as it is.
    expect(await removeStoredJmriCvs(t.db, store, silentLogger)).toEqual({ converted: 0, removed: 0 });
    const ids = (t.db.$client.prepare('select id from attachments').all() as { id: string }[]).map((r) => r.id);
    expect(ids).toContain(first.id);
    expect(ids).not.toContain(second.id);
    expect(ids).toContain(profile.id);
    const sources = t.db.$client.prepare('select source_attachment_id as s from import_batches').all();
    expect(sources).toEqual([{ s: first.id }, { s: first.id }]);
    expect(await store.read(second.sha256)).toBeNull();
  });
});
