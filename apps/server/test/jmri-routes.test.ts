import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReference } from '@railtally/core';
import { schema } from '@railtally/db';
import { strFromU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStore } from '../src/files/store.ts';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const fixture = (name: string) => readFileSync(new URL(`../../../test-fixtures/jmri/roster/${name}`, import.meta.url));

describe('DecoderPro roster import routes', () => {
  it('uploads the real roster, previews, applies, re-plans without duplicates and undoes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-jmri-'));
    try {
      const t = await ownerApp({ files: new FileStore(dir) });
      const upload = async (name: string, bytes: Uint8Array<ArrayBuffer>) => {
        const form = new FormData();
        form.set('file', new File([bytes], name));
        return t.app.request(`/api/collections/${t.collectionId}/jmri/roster/files`, {
          method: 'POST',
          headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
          body: form,
        });
      };
      const up = await upload('roster.xml', new Uint8Array(fixture('roster.xml')));
      expect(up.status).toBe(201);
      const file = await body(up);
      expect(file).toMatchObject({ filename: 'roster.xml', kind: 'index', count: 9 });
      expect(file.jmriVersion).toMatch(/^5\.16/);

      const plan = await body(t.send('POST', '/jmri/roster/plan', { fileId: file.fileId }));
      expect(plan.counts).toMatchObject({ entries: 9, create: 9, update: 0 });
      expect(plan.needsScale).toBe(true);

      const noScale = await t.send('POST', '/jmri/roster', { fileId: file.fileId });
      expect(noScale.status).toBe(400);

      const scale = createReference(t.db, { collectionId: t.collectionId, actor: { kind: 'system' } }, 'scale', {
        name: 'N (test)',
        ratio: 160,
        gaugeMm: 9,
      });
      const applied = await t.send('POST', '/jmri/roster', {
        fileId: file.fileId,
        scaleId: scale.id,
        choices: { 'USN-100': 'skip' },
      });
      expect(applied.status).toBe(201);
      const result = await body(applied);
      expect(result.plan.counts).toMatchObject({ create: 8, skip: 1 });
      expect(result.batch.sourceKind).toBe('jmri_roster');

      const again = await body(t.send('POST', '/jmri/roster/plan', { fileId: file.fileId }));
      expect(again.counts).toMatchObject({ update: 8, create: 1, changes: 0 });

      const history = await body(t.send('GET', '/imports'));
      expect(history.items[0]).toMatchObject({ sourceKind: 'jmri_roster', sourceFilename: 'roster.xml' });
      const undone = await t.send('POST', `/imports/${result.batch.id}/undo`);
      expect(undone.status).toBe(200);
      const after = await body(t.send('POST', '/jmri/roster/plan', { fileId: file.fileId }));
      expect(after.counts).toMatchObject({ create: 9 });

      const bad = await upload('cars.xml', new TextEncoder().encode('<operations-config/>'));
      expect(bad.status).toBe(415);
      expect((await body(bad)).message).toMatch(/doesn't look like a JMRI roster/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('asks for a new upload when a stored roster no longer reads as one (TS-5)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-jmri-'));
    try {
      const files = new FileStore(dir);
      const t = await ownerApp({ files });
      const form = new FormData();
      form.set('file', new File([new Uint8Array(fixture('roster.xml'))], 'roster.xml'));
      const up = await body(
        t.app.request(`/api/collections/${t.collectionId}/jmri/roster/files`, {
          method: 'POST',
          headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
          body: form,
        }),
      );
      const sha = (t.db.select().from(schema.attachments).all() as { id: string; sha256: string }[]).find(
        (a) => a.id === up.fileId,
      )?.sha256 as string;
      // A stored upload from another version, say, or one that came back damaged in a restore.
      // An entry with a field of the wrong type, too: it would fail deep in matching (Codex review).
      const real = JSON.parse(readFileSync(files.filePath(sha), 'utf8'));
      const badEntry = JSON.stringify({ ...real, entries: [{ ...real.entries[0], functionLabels: null }] });
      // And a number JSON can't hold (1e400 reads as Infinity) (Codex review).
      const huge = JSON.stringify({ ...real, entries: [{ ...real.entries[0], extra: { n: 0 } }] }).replace(
        '"n":0',
        '"n":1e400',
      );
      for (const stored of ['{"kind":"index"}', 'null', 'not json', badEntry, huge]) {
        writeFileSync(files.filePath(sha), stored);
        const res = await t.send('POST', '/jmri/roster/plan', { fileId: up.fileId });
        expect(res.status).toBe(415);
        expect((await body(res)).message).toMatch(/Upload the roster again/);
      }
      // Deeply nested JMRI fields are checked without recursion: still a roster (Codex review).
      const depth = 20_000;
      const deep = `${'{"a":'.repeat(depth)}1${'}'.repeat(depth)}`;
      const entry = JSON.stringify({ ...real.entries[0], extra: {} }).replace('"extra":{}', `"extra":{"deep":${deep}}`);
      writeFileSync(
        files.filePath(sha),
        JSON.stringify({ ...real, entries: [] }).replace('"entries":[]', `"entries":[${entry}]`),
      );
      const deepRes = await t.send('POST', '/jmri/roster/plan', { fileId: up.fileId });
      expect(deepRes.status).toBe(200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exports updated copies of the roster folder: RailTally IDs, new locos, CVs untouched', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-jmri-export-'));
    try {
      const t = await ownerApp({ files: new FileStore(dir) });
      const post = (path: string, name: string, bytes: Uint8Array<ArrayBuffer>) => {
        const form = new FormData();
        form.set('file', new File([bytes], name));
        return t.app.request(`/api/collections/${t.collectionId}${path}`, {
          method: 'POST',
          headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
          body: form,
        });
      };
      const scale = createReference(t.db, { collectionId: t.collectionId, actor: { kind: 'system' } }, 'scale', {
        name: 'N (test)',
        ratio: 160,
        gaugeMm: 9,
      });
      // Import the roster first (all 9 become linked items).
      const up = await body(post('/jmri/roster/files', 'roster.xml', new Uint8Array(fixture('roster.xml'))));
      await t.send('POST', '/jmri/roster', { fileId: up.fileId, scaleId: scale.id });

      const folder = zipSync({
        'roster/roster.xml': new Uint8Array(fixture('roster.xml')),
        'roster/NS_911.xml': new Uint8Array(fixture('NS_911.xml')),
        'roster/NS_3052.jpg': new Uint8Array([1, 2, 3]),
      });
      const zipUp = await post('/jmri/roster/export/files', 'roster.zip', folder as Uint8Array<ArrayBuffer>);
      expect(zipUp.status).toBe(201);
      const file = await body(zipUp);
      expect(file.count).toBe(9);

      const plan = await body(t.send('POST', '/jmri/roster/export/plan', { fileId: file.fileId }));
      expect(plan.updates).toHaveLength(9);
      expect(plan.updates.every((u: { railtallyId: string | null }) => u.railtallyId)).toBe(true);
      expect(plan.newLocos).toEqual([]);

      const res = await t.send('POST', '/jmri/roster/export', { fileId: file.fileId });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/zip');
      const out = unzipSync(new Uint8Array(await res.arrayBuffer()));
      expect(Object.keys(out).sort()).toEqual(['READ-ME-FIRST.txt', 'roster/NS_911.xml', 'roster/roster.xml']);
      const loco = strFromU8(out['roster/NS_911.xml'] as Uint8Array);
      for (const line of String(fixture('NS_911.xml'))
        .split('\n')
        .filter((l) => l.includes('CVvalue'))) {
        expect(loco).toContain(line);
      }
      expect(loco).toContain('<key>RailTally</key>');
      const readme = strFromU8(out['READ-ME-FIRST.txt'] as Uint8Array);
      expect(readme).toMatch(/Close JMRI/);
      expect(readme).toMatch(/Not updated .*NS_3052\.xml/);

      // Importing the exported roster links everything and changes nothing.
      const back = await body(
        post('/jmri/roster/files', 'roster.xml', out['roster/roster.xml'] as Uint8Array<ArrayBuffer>),
      );
      const again = await body(t.send('POST', '/jmri/roster/plan', { fileId: back.fileId }));
      expect(again.counts).toMatchObject({ update: 9, create: 0, changes: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never keeps CVs: not as an attachment, not after an export (rule 9, Codex review #10)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-jmri-cv-'));
    try {
      const tempDir = join(dir, 'tmp');
      const t = await ownerApp({ files: new FileStore(join(dir, 'files')), tempDir });
      const post = (path: string, name: string, bytes: Uint8Array<ArrayBuffer>) => {
        const form = new FormData();
        form.set('file', new File([bytes], name));
        return t.app.request(`/api/collections/${t.collectionId}${path}`, {
          method: 'POST',
          headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
          body: form,
        });
      };
      const stored = () =>
        readdirSync(dir, { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile())
          .map((e) => readFileSync(join(e.parentPath, e.name), 'utf8'));
      expect(String(fixture('NS_911.xml'))).toContain('CVvalue');

      // A locomotive file (CVs inside) imported: only what was read is kept.
      const up = await body(post('/jmri/roster/files', 'NS_911.xml', new Uint8Array(fixture('NS_911.xml'))));
      expect(up.count).toBe(1);
      expect(stored().some((f) => f.includes('CVvalue'))).toBe(false);
      const plan = await body(t.send('POST', '/jmri/roster/plan', { fileId: up.fileId }));
      expect(plan.counts).toMatchObject({ entries: 1 });
      const scale = createReference(t.db, { collectionId: t.collectionId, actor: { kind: 'system' } }, 'scale', {
        name: 'N (test)',
        ratio: 160,
        gaugeMm: 9,
      });
      expect((await t.send('POST', '/jmri/roster', { fileId: up.fileId, scaleId: scale.id })).status).toBe(201);

      // An export upload waits in scratch, and is gone once the export is made.
      const folder = zipSync({
        'roster/roster.xml': new Uint8Array(fixture('roster.xml')),
        'roster/NS_911.xml': new Uint8Array(fixture('NS_911.xml')),
      });
      // Only the newest three uploads wait per collection.
      for (let i = 0; i < 3; i++) await post('/jmri/roster/export/files', 'old.zip', folder as Uint8Array<ArrayBuffer>);
      const zip = await body(post('/jmri/roster/export/files', 'roster.zip', folder as Uint8Array<ArrayBuffer>));
      expect(readdirSync(join(tempDir, 'jmri-export', t.collectionId))).toHaveLength(3);
      expect(readdirSync(join(dir, 'files'), { recursive: true }).length).toBeGreaterThan(0);
      // Another collection can't use it, not even with its id (Codex review of 1548ea3).
      const created = await t.app.request('/api/collections', {
        method: 'POST',
        headers: { cookie: t.cookie, origin: 'http://localhost:8080', 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Other', baseCurrency: 'USD' }),
      });
      const made = await body(created);
      const other = made.id ?? made.collection?.id;
      expect(other).toBeTruthy();
      const stolen = await t.app.request(`/api/collections/${other}/jmri/roster/export/plan`, {
        method: 'POST',
        headers: { cookie: t.cookie, origin: 'http://localhost:8080', 'content-type': 'application/json' },
        body: JSON.stringify({ fileId: zip.fileId }),
      });
      expect(stolen.status).toBe(415);
      expect((await t.send('POST', '/jmri/roster/export', { fileId: zip.fileId })).status).toBe(200);
      expect(readdirSync(join(tempDir, 'jmri-export', t.collectionId))).toHaveLength(2);
      const reused = await t.send('POST', '/jmri/roster/export/plan', { fileId: zip.fileId });
      expect(reused.status).toBe(415);
      expect(stored().some((f) => f.includes('CVvalue'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
