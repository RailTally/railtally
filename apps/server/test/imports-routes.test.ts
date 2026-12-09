import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStore } from '../src/files/store.ts';
import { body, cleanups, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const workbook = readFileSync(new URL('../../../test-fixtures/model-rr-inventory.xlsx', import.meta.url));

describe('import routes', () => {
  it('uploads a workbook, previews a sheet, plans, applies and undoes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-import-'));
    try {
      const t = await ownerApp({ files: new FileStore(dir) });
      const form = new FormData();
      form.set('file', new File([new Uint8Array(workbook)], 'model-rr-inventory.xlsx'));
      const up = await t.app.request(`/api/collections/${t.collectionId}/imports/files`, {
        method: 'POST',
        headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
        body: form,
      });
      expect(up.status).toBe(201);
      const file = await body(up);
      const loco = file.sheets.find((s: { name: string }) => s.name === 'Locomotives');
      expect(loco.rowCount).toBeGreaterThan(5);

      const preview = await body(t.send('GET', `/imports/files/${file.fileId}/sheets/${loco.index}?rows=5`));
      expect(preview.rows[0][0]).toBe('Manufacture');

      const mapping = {
        headerRow: 1,
        firstColumn: 'A',
        lastColumn: 'I',
        defaults: { category: 'locomotive', status: 'owned' },
        columns: {
          A: { field: 'manufacturer' },
          B: { field: 'catalogNumber' },
          C: { field: 'productName' },
          H: { field: 'cost' },
        },
        saveAs: 'Locomotive sheet',
      };
      const plan = await body(t.send('POST', '/imports/plan', { fileId: file.fileId, sheet: loco.index, mapping }));
      expect(plan.counts.items).toBe(10);
      expect((await body(t.send('GET', '/items'))).items).toEqual([]);

      const applied = await t.send('POST', '/imports', { fileId: file.fileId, sheet: loco.index, mapping });
      expect(applied.status).toBe(201);
      const { batch } = await body(applied);
      expect((await body(t.send('GET', '/items'))).items).toHaveLength(10);
      expect((await body(t.send('GET', '/imports'))).items[0]).toMatchObject({ id: batch.id, status: 'applied' });
      expect((await body(t.send('GET', '/import-mappings'))).items[0]).toMatchObject({ name: 'Locomotive sheet' });

      const undone = await body(t.send('POST', `/imports/${batch.id}/undo`));
      expect(undone.removed).toBeGreaterThan(10);
      expect((await body(t.send('GET', '/items'))).items).toEqual([]);

      // Sent twice with one request id (the first reply lost): imported once. The same id with
      // a different mapping is refused (Codex adversarial review 2026-12-09, batch 4).
      const requestId = crypto.randomUUID();
      const once = await body(
        t.send('POST', '/imports', { fileId: file.fileId, sheet: loco.index, mapping, requestId }),
      );
      const twice = await t.send('POST', '/imports', { fileId: file.fileId, sheet: loco.index, mapping, requestId });
      expect(twice.status).toBe(201);
      expect((await body(twice)).batch.id).toBe(once.batch.id);
      expect((await body(t.send('GET', '/items'))).items).toHaveLength(10);
      const other = await t.send('POST', '/imports', {
        fileId: file.fileId,
        sheet: loco.index,
        mapping: { ...mapping, saveAs: undefined, defaults: { category: 'locomotive', status: 'wishlist' } },
        requestId,
      });
      expect(other.status).toBe(400);
      await t.send('POST', `/imports/${once.batch.id}/undo`);

      const bad = new FormData();
      bad.set('file', new File([new TextEncoder().encode('\u0000\u0001binary')], 'x.xlsx'));
      const refused = await t.app.request(`/api/collections/${t.collectionId}/imports/files`, {
        method: 'POST',
        headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
        body: bad,
      });
      expect(refused.status).toBe(415);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a sheet too big to import whole (Codex adversarial review 2026-12-09, batch 4)', () => {
  it('uploads and says so, then refuses to preview the import rather than cut it short', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-import-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const t = await ownerApp({ files: new FileStore(dir) });
    const csv = ['Model', ...Array.from({ length: 10_001 }, (_, i) => `Car ${i}`)].join('\n');
    const form = new FormData();
    form.set('file', new File([csv], 'big.csv'));
    const up = await t.app.request(`/api/collections/${t.collectionId}/imports/files`, {
      method: 'POST',
      headers: { cookie: t.cookie, origin: 'http://localhost:8080' },
      body: form,
    });
    expect(up.status).toBe(201);
    const file = await body(up);
    expect(file.sheets[0]).toMatchObject({ cutOff: true, rowCount: 10_000 });
    const mapping = {
      headerRow: 1,
      firstColumn: 'A',
      lastColumn: 'A',
      defaults: { category: 'rolling_stock', status: 'owned' },
      columns: { A: { field: 'productName' } },
    };
    const plan = await t.send('POST', '/imports/plan', { fileId: file.fileId, sheet: 0, mapping });
    expect(plan.status).toBe(415);
    expect((await body(plan)).messageKey).toBe('server.imports.sheetCutOff');
    const applied = await t.send('POST', '/imports', { fileId: file.fileId, sheet: 0, mapping });
    expect(applied.status).toBe(415);
    expect((await body(t.send('GET', '/items'))).items).toEqual([]);
  });
});
