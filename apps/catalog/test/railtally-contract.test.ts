// The contract between RailTally and the catalog (D4, S3/S4 leftover closed 2026-12-12): what
// RailTally's core builds for a send or a correction is fed to the catalog's own API, so a change
// on either side that the other can't read fails here, not on someone's install. Both sides are
// the real code: core's builders on a migrated RailTally database, the catalog app on its own.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addIdentifier,
  buildCatalogSubmission,
  buildCorrection,
  CatalogProductInput,
  createProduct,
  createReference,
  getProduct as getRailTallyProduct,
  linkToCatalogProduct,
  setProductContents,
  updateProduct,
} from '@railtally/core';
import { openDatabase, runMigrations } from '@railtally/db';
import { collections, users } from '@railtally/db/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { createCatalogApp } from '../src/app.ts';
import { BUNDLED_SEED_DIR } from '../src/config.ts';
import { openCatalog } from '../src/db.ts';
import { loadReferences } from '../src/references.ts';
import { createSubmitterKey } from '../src/submissions.ts';
import { applyUpload, planUpload } from '../src/upload.ts';

const refs = loadReferences(BUNDLED_SEED_DIR);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The catalog with one Atlas hopper, its app, and a submit key. */
function catalogSide() {
  const db = openCatalog(':memory:');
  const csv = [
    'category,catalog_number,name,scale,road_name,road_number',
    'rolling_stock,50005840,Covered hopper,N,CN,378211',
  ].join('\n');
  applyUpload(
    db,
    refs,
    planUpload(db, refs, new TextEncoder().encode(csv), {
      manufacturerKey: 'mfr:atlas',
      licence: 'CC0-1.0',
      credit: null,
      permission: 'Test',
      uploadedBy: 'tester',
      fileName: 'test.csv',
    }),
  );
  const hopper = (db.prepare("SELECT id FROM products WHERE catalog_number = '50005840'").get() as { id: string }).id;
  const dataDir = mkdtempSync(join(tmpdir(), 'rt-catalog-contract-'));
  dirs.push(dataDir);
  const app = createCatalogApp({
    db: () => db,
    refs,
    exportsDir: join(dataDir, 'exports'),
    publicUrl: 'http://catalog.test',
    ratePerMinute: 1000,
    clientAddress: () => 'peer',
  });
  const made = createSubmitterKey(db, { displayName: 'Contract test', agreeCc0: true });
  if (!made.ok) throw new Error(made.message);
  const submit = (body: unknown) =>
    app.request('/api/v1/submissions', {
      method: 'POST',
      headers: { authorization: `Bearer ${made.key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { db, app, hopper, submit };
}

/** A RailTally collection whose lists carry the catalog's keys, as the bundled seed gives them. */
function railTallySide() {
  const db = openDatabase(':memory:');
  runMigrations(db, { backupDir: null });
  const user = db.insert(users).values({ displayName: 'Ada' }).returning().get();
  const collection = db
    .insert(collections)
    .values({ name: 'Mine', baseCurrency: 'USD', createdBy: user.id })
    .returning()
    .get();
  const ctx = { collectionId: collection.id, actor: { kind: 'user' as const, userId: user.id } };
  const keyed = (kind: 'manufacturer' | 'road_name' | 'scale', table: string, input: object, key: string | null) => {
    const row = createReference(db, ctx, kind, input as never);
    if (key) db.$client.prepare(`update ${table} set global_key = ? where id = ?`).run(key, row.id);
    return row;
  };
  const atlas = keyed('manufacturer', 'manufacturers', { name: 'Atlas' }, 'mfr:atlas');
  const cn = keyed('road_name', 'road_names', { name: 'Canadian National', kind: 'class1' }, 'road:cn');
  // An entry the catalog's lists don't have: it goes as text for the reviewer.
  const local = keyed('road_name', 'road_names', { name: 'Pine Ridge & Western', kind: 'shortline' }, null);
  const n = keyed('scale', 'scales', { name: 'N', ratio: 160, gaugeMm: 9 }, 'scale:n');
  return { db, ctx, collectionId: collection.id, atlas, cn, local, n };
}

describe('RailTally → catalog contract', () => {
  it('the catalog takes a send as core builds it: facts, release, barcode, an unlisted entry and a pack', async () => {
    const cat = catalogSide();
    const rt = railTallySide();
    const base = { manufacturerId: rt.atlas.id, scaleId: rt.n.id };
    const car = createProduct(rt.db, rt.ctx, {
      ...base,
      category: 'rolling_stock',
      name: 'Covered hopper',
      catalogNumber: '50009999',
      factoryRoadNameId: rt.cn.id,
      factoryRoadNumber: '000123',
      releaseLabel: 'Release 2',
      release: { on: '2026-10-01', precision: 'month' },
      msrp: { amountMinor: 2995, currency: 'USD' },
      attributes: { length_scale_ft: 54 },
    }).product;
    addIdentifier(rt.db, rt.ctx, car.id, { kind: 'upc', value: '036000291452' });
    const shortline = createProduct(rt.db, rt.ctx, {
      ...base,
      category: 'rolling_stock',
      name: 'Boxcar',
      catalogNumber: '50008888',
      factoryRoadNameId: rt.local.id,
      factoryRoadNumber: '7',
    }).product;
    const piece = (n: number) =>
      createProduct(rt.db, rt.ctx, {
        ...base,
        category: 'rolling_stock',
        name: `Gondola ${n}`,
        catalogNumber: `5000777${n}`,
        factoryRoadNameId: rt.cn.id,
        factoryRoadNumber: `90${n}`,
      }).product;
    const pack = createProduct(rt.db, rt.ctx, {
      ...base,
      category: 'rolling_stock',
      name: 'Gondola 2-pack',
      catalogNumber: '50007700',
      piecesPerPack: 2,
    }).product;
    setProductContents(rt.db, rt.ctx, pack.id, [
      { childProductId: piece(1).id, quantity: 1 },
      { childProductId: piece(2).id, quantity: 1 },
    ]);

    const built = buildCatalogSubmission(rt.db, rt.collectionId, { productIds: [car.id, shortline.id, pack.id] });
    const res = await cat.submit({ sendId: 'contract-0001', items: built.batch.items });
    const answer = (await res.json()) as { items?: { ref: string }[]; problems?: unknown };
    expect(answer.problems).toBeUndefined();
    expect(res.status).toBe(201);
    expect(answer.items?.map((i) => i.ref).sort()).toEqual(Object.keys(built.refs).sort());
  });

  it('the catalog takes a correction as core builds it from a copy of its own product', async () => {
    const cat = catalogSide();
    const rt = railTallySide();
    // Copied as RailTally's server reads it: the product API's answer through core's parser.
    const fetched = await (await cat.app.request(`/api/v1/products/${cat.hopper}`)).json();
    const copy = createProduct(rt.db, rt.ctx, {
      category: 'rolling_stock',
      name: 'Covered hopper',
      manufacturerId: rt.atlas.id,
      catalogNumber: '50005840',
      factoryRoadNameId: rt.cn.id,
      factoryRoadNumber: '378211',
    }).product;
    linkToCatalogProduct(rt.db, rt.ctx, copy.id, CatalogProductInput.parse(fetched));
    const now = getRailTallyProduct(rt.db, rt.collectionId, copy.id);
    updateProduct(rt.db, rt.ctx, copy.id, {
      version: now.version,
      name: 'Covered hopper 3-bay',
      factoryRoadNumber: '378212',
    });

    const built = buildCorrection(rt.db, rt.collectionId, copy.id, {
      fields: ['name', 'roadNumber'],
      sourceNote: 'From the box',
    });
    const res = await cat.submit({ sendId: 'contract-0002', items: built.batch.items });
    const answer = (await res.json()) as { items?: { ref: string }[]; problems?: unknown };
    expect(answer.problems).toBeUndefined();
    expect(res.status).toBe(201);
    expect(answer.items?.map((i) => i.ref)).toEqual(['p1']);
    // It reached the right product, at the revision copied.
    const row = cat.db.prepare("SELECT product_id, base_revision FROM submissions WHERE kind = 'update'").get() as {
      product_id: string;
      base_revision: number;
    };
    expect(row).toEqual({ product_id: cat.hopper, base_revision: 1 });
  });
});
