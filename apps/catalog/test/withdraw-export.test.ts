// A withdrawal whose export rewrite fails takes the old export down (Codex review of f6b04d5).
// In its own file because it mocks the export module.

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const failing = vi.hoisted(() => ({ on: false }));
vi.mock('../src/export.ts', async (original) => {
  const real = await original<typeof import('../src/export.ts')>();
  return {
    ...real,
    writeExport: (...args: Parameters<typeof real.writeExport>) => {
      if (failing.on) throw new Error('disk full');
      return real.writeExport(...args);
    },
  };
});

const { createCatalogApp } = await import('../src/app.ts');
const { createStaff } = await import('../src/auth.ts');
const { BUNDLED_SEED_DIR } = await import('../src/config.ts');
const { openCatalog } = await import('../src/db.ts');
const { writeExport } = await import('../src/export.ts');
const { loadReferences } = await import('../src/references.ts');
const { applyUpload, planUpload } = await import('../src/upload.ts');

const refs = loadReferences(BUNDLED_SEED_DIR);
const dirs: string[] = [];
afterEach(() => {
  failing.on = false;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const CSV = [
  'category,catalog_number,name,scale,road_name,road_number,car_type,msrp',
  'rolling_stock,50005840,Cylindrical covered hopper,N,CN,378211,Cylindrical covered hopper,27.95',
].join('\n');

describe('withdrawing when the export cannot be rewritten', () => {
  it('takes the served export down and says so', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'rt-catalog-withdraw-'));
    dirs.push(dataDir);
    const exportsDir = join(dataDir, 'exports');
    const db = openCatalog(':memory:');
    applyUpload(
      db,
      refs,
      planUpload(db, refs, new TextEncoder().encode(CSV), {
        manufacturerKey: 'mfr:atlas',
        licence: 'CC0-1.0',
        permission: 'test',
        uploadedBy: 'test',
        fileName: 'atlas.csv',
      }),
    );
    writeExport(db, exportsDir);
    const password = await createStaff(db, { username: 'maint', displayName: 'Maintainer' });
    const app = createCatalogApp({
      db: () => db,
      admin: { refs, dataDir, backupsDir: join(dataDir, 'backups') },
      exportsDir,
      publicUrl: 'http://catalog.test',
      ratePerMinute: 1000,
      clientAddress: () => 'peer',
    });
    const login = await app.request('/admin/login', {
      method: 'POST',
      body: new URLSearchParams({ username: 'maint', password }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const id = (db.prepare('SELECT id FROM products').get() as { id: string }).id;
    const html = await (await app.request(`/admin/products/${id}`, { headers: { cookie } })).text();
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';
    expect((await app.request('/exports/v1/manifest.json')).status).toBe(200);

    failing.on = true;
    const res = await app.request(`/admin/products/${id}/withdraw`, {
      method: 'POST',
      headers: { cookie },
      body: new URLSearchParams({ csrf, replacedBy: '', reason: 'private text' }),
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toContain('msg=withdrawnNoExport');
    expect(existsSync(join(exportsDir, 'v1'))).toBe(false);
    expect((await app.request('/exports/v1/manifest.json')).status).toBe(404);
    const after = await (await app.request(res.headers.get('location') ?? '', { headers: { cookie } })).text();
    expect(after).toContain('export downloads are off');
  });
});
