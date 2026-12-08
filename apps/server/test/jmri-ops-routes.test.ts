import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createItem, createProduct, createReference } from '@railtally/core';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStore } from '../src/files/store.ts';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const fixture = (name: string) =>
  readFileSync(new URL(`../../../test-fixtures/jmri/operations/${name}`, import.meta.url), 'utf8');

const folderZip = () =>
  zipSync({
    'operations/OperationsCarRoster.xml': strToU8(fixture('OperationsCarRoster.xml')),
    'operations/OperationsEngineRoster.xml': strToU8(fixture('OperationsEngineRoster.xml')),
    'operations/Operations.xml': strToU8(fixture('Operations.xml')),
  });

async function world(dir: string) {
  const t = await ownerApp({ files: new FileStore(dir) });
  const ctx = { collectionId: t.collectionId, actor: { kind: 'system' as const } };
  const natx = createReference(t.db, ctx, 'road_name', { name: 'NATX (test)', reportingMark: 'NATX', kind: 'leasing' });
  const scale = createReference(t.db, ctx, 'scale', { name: 'N (test)', ratio: 160, gaugeMm: 9 });
  const { product } = createProduct(t.db, ctx, { category: 'rolling_stock', name: 'Tank car kit', scaleId: scale.id });
  const tank = createItem(t.db, ctx, {
    productId: product.id,
    status: 'owned',
    currentRoadNameId: natx.id,
    currentRoadNumber: '250924',
  });
  const upload = (path: string, name: string, bytes: Uint8Array) => {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(bytes)], name));
    return t.app.request(`/api/collections/${t.collectionId}${path}`, {
      method: 'POST',
      headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
      body: form,
    });
  };
  return { ...t, ctx, scale, tank, upload };
}

describe('OperationsPro routes', () => {
  it('imports from a zip or a single file, then undoes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-ops-'));
    try {
      const t = await world(dir);
      const up = await t.upload('/jmri/ops/files', 'operations.zip', folderZip());
      expect(up.status).toBe(201);
      const file = await body(up);
      expect(file).toMatchObject({ cars: 7, engines: 2, scale: 2, lengthUnit: 'feet' });
      expect(file.jmriVersion).toMatch(/^5\.16/);

      const plan = await body(t.send('POST', '/jmri/ops/plan', { fileId: file.fileId }));
      expect(plan.counts).toMatchObject({ cars: 7, engines: 2, update: 1 });
      const row = plan.rows.find((r: { key: string }) => r.key === 'car:NATX250924');
      expect(row).toMatchObject({ action: 'update', item: { id: t.tank.id } });

      const applied = await t.send('POST', '/jmri/ops', { fileId: file.fileId });
      expect(applied.status).toBe(201);
      const result = await body(applied);
      expect(result.batch.sourceKind).toBe('jmri_ops');
      const item = await body(t.send('GET', `/items/${t.tank.id}`));
      expect(item.equipment).toMatchObject({ lengthScaleFt: 40, color: 'Black' });

      const undone = await t.send('POST', `/imports/${result.batch.id}/undo`);
      expect(undone.status).toBe(200);
      expect((await body(t.send('GET', `/items/${t.tank.id}`))).equipment.lengthScaleFt).toBeNull();

      const single = await t.upload(
        '/jmri/ops/files',
        'OperationsEngineRoster.xml',
        strToU8(fixture('OperationsEngineRoster.xml')),
      );
      expect(await body(single)).toMatchObject({ cars: 0, engines: 2, scale: null });

      const bad = await t.upload('/jmri/ops/files', 'roster.xml', strToU8('<roster-config><roster/></roster-config>'));
      expect(bad.status).toBe(415);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exports changed files only, leaving the rest of JMRI alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-ops-export-'));
    try {
      const t = await world(dir);
      // RailTally knows a measured weight that JMRI's calculator got wrong.
      await t.send('PATCH', `/items/${t.tank.id}`, { version: 1, equipment: { weightG: 51 } });
      const xmlOnly = await t.upload('/jmri/ops/export/files', 'cars.xml', strToU8(fixture('OperationsCarRoster.xml')));
      expect(xmlOnly.status).toBe(415);
      const up = await body(await t.upload('/jmri/ops/export/files', 'operations.zip', folderZip()));
      const plan = await body(t.send('POST', '/jmri/ops/export/plan', { fileId: up.fileId }));
      expect(plan.updates).toHaveLength(1);
      expect(plan.updates[0]).toMatchObject({ entryId: 'NATX250924', attrs: { weight: '1.8' } });

      const res = await t.send('POST', '/jmri/ops/export', { fileId: up.fileId });
      expect(res.status).toBe(200);
      const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
      expect(Object.keys(files).sort()).toEqual(['READ-ME-FIRST.txt', 'operations/OperationsCarRoster.xml']);
      const cars = strFromU8(files['operations/OperationsCarRoster.xml'] as Uint8Array);
      expect(cars.replace('weight="1.8"', 'weight="1.2"')).toBe(fixture('OperationsCarRoster.xml'));
      expect(strFromU8(files['READ-ME-FIRST.txt'] as Uint8Array)).toContain('Changed cars: 1.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps only the Ops files from a whole-profile zip, never the roster with its CVs (rule 9)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-ops-profile-'));
    try {
      const t = await world(dir);
      const loco = readFileSync(new URL('../../../test-fixtures/jmri/roster/NS_911.xml', import.meta.url));
      expect(String(loco)).toContain('CVvalue');
      const profile = zipSync({
        'roster.xml': strToU8('<roster-config/>'),
        'roster/NS_911.xml': new Uint8Array(loco),
        'operations/OperationsCarRoster.xml': strToU8(fixture('OperationsCarRoster.xml')),
        'operations/OperationsEngineRoster.xml': strToU8(fixture('OperationsEngineRoster.xml')),
        'operations/Operations.xml': strToU8(fixture('Operations.xml')),
      });
      for (const path of ['/jmri/ops/files', '/jmri/ops/export/files']) {
        const up = await body(await t.upload(path, 'profile.zip', profile));
        expect(up.cars).toBe(7);
      }
      const stored = readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => readFileSync(join(e.parentPath, e.name)));
      for (const bytes of stored) {
        const names = Object.keys(unzipSync(new Uint8Array(bytes)));
        expect(names.sort()).toEqual([
          'operations/Operations.xml',
          'operations/OperationsCarRoster.xml',
          'operations/OperationsEngineRoster.xml',
        ]);
      }
      // A DecoderPro file renamed to Operations.xml isn't kept either.
      const disguised = zipSync({
        'operations/OperationsCarRoster.xml': strToU8(fixture('OperationsCarRoster.xml')),
        'operations/Operations.xml': new Uint8Array(loco),
      });
      const sneaky = await body(await t.upload('/jmri/ops/files', 'sneaky.zip', disguised));
      expect(sneaky.cars).toBe(7);
      const afterSneaky = readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => readFileSync(join(e.parentPath, e.name)));
      for (const bytes of afterSneaky) {
        for (const f of Object.values(unzipSync(new Uint8Array(bytes)))) expect(strFromU8(f)).not.toContain('CVvalue');
      }
      // A zip left with no Ops files once the disguised one is dropped is refused, not stored.
      const before = afterSneaky.length;
      const onlyDisguised = zipSync({ 'operations/Operations.xml': new Uint8Array(loco) });
      const empty = await t.upload('/jmri/ops/export/files', 'empty.zip', onlyDisguised);
      expect(empty.status).toBe(415);
      expect(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())).toHaveLength(before);
      // A car or engine roster that doesn't read as one is refused, not quietly dropped: the
      // import would miss that stock and the export would start a new roster over it.
      for (const bad of [
        new Uint8Array(loco),
        strToU8('<operations-config><cars>'),
        strToU8(fixture('OperationsEngineRoster.xml')),
      ]) {
        const halfZip = zipSync({
          'operations/Operations.xml': strToU8(fixture('Operations.xml')),
          'operations/OperationsEngineRoster.xml': strToU8(fixture('OperationsEngineRoster.xml')),
          'operations/OperationsCarRoster.xml': bad,
        });
        for (const path of ['/jmri/ops/files', '/jmri/ops/export/files']) {
          const refused = await t.upload(path, 'half.zip', halfZip);
          expect(refused.status).toBe(415);
          // Named, even when the file isn't readable XML at all.
          expect((await body(refused)).message).toContain('operations/OperationsCarRoster.xml');
        }
      }
      expect(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())).toHaveLength(before);
      // The slim copy still exports.
      const up = await body(await t.upload('/jmri/ops/export/files', 'profile.zip', profile));
      expect((await t.send('POST', '/jmri/ops/export/plan', { fileId: up.fileId })).status).toBe(200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts the car file for a JMRI profile with no cars yet', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-ops-fresh-'));
    try {
      const t = await world(dir);
      const tankType = createReference(t.db, t.ctx, 'car_type', { name: 'Tank car (test)' });
      await t.send('PATCH', `/items/${t.tank.id}`, {
        version: 1,
        equipment: { carTypeId: tankType.id, lengthScaleFt: 40 },
      });
      const fresh = zipSync({ 'operations/Operations.xml': strToU8(fixture('Operations.xml')) });
      const up = await t.upload('/jmri/ops/export/files', 'operations.zip', fresh);
      expect(up.status).toBe(201);
      const file = await body(up);
      const plan = await body(t.send('POST', '/jmri/ops/export/plan', { fileId: file.fileId }));
      expect(plan.newCars[0]).toMatchObject({ itemId: t.tank.id, jmri: { id: 'NATX250924', length: '40' } });
      const res = await t.send('POST', '/jmri/ops/export', { fileId: file.fileId, include: [t.tank.id] });
      expect(res.status).toBe(200);
      const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
      const cars = strFromU8(files['operations/OperationsCarRoster.xml'] as Uint8Array);
      expect(cars).toContain(
        '<car id="NATX250924" roadName="NATX" roadNumber="250924" type="Tank car (test)" length="40"',
      );
      expect(strFromU8(files['READ-ME-FIRST.txt'] as Uint8Array)).toContain('New cars: 1.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
