// The community catalog for Claude (MCP, the maintainer 2026-12-13): lookup_catalog, and drafts that lean on
// the catalog while lookups are on. Claude never creates products: a catalog product already
// copied is reused, otherwise the catalog only fills blanks and a note names it.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { type CatalogProduct, setInstallSetting } from '@railtally/core';
import { schema } from '@railtally/db';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiToken, revokeApiToken } from '../src/auth/api-tokens.ts';
import { type CatalogClient, CatalogError } from '../src/catalog-client.ts';
import { MAX_AUTO_SEARCHES, MCP_CATALOG_TOOL_NAMES } from '../src/mcp/catalog-tools.ts';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const base: CatalogProduct = {
  id: '01a22ce3-0000-7000-8000-00000000000a',
  revision: 1,
  category: 'rolling_stock',
  manufacturerKey: 'mfr:atlas',
  productLineKey: null,
  catalogNumber: '50005840',
  scaleKey: 'scale:n',
  name: 'Cylindrical covered hopper',
  roadNameKey: 'road:cn',
  roadNumber: '378211',
  reportingMark: 'CN',
  carTypeKey: null,
  prototypeModelKey: null,
  trackSystemKey: null,
  piecesPerPack: 1,
  isKit: false,
  releases: [{ label: '2024 run', on: '2024-05-01', precision: 'month', msrpMinor: 3295, msrpCurrency: 'USD' }],
  identifiers: [{ kind: 'upc', value: '732304123456' }],
  contents: [],
  licence: 'CC-BY-4.0',
  credit: 'Atlas Model Railroad Co.',
};
// The same catalog number in another road number.
const second: CatalogProduct = { ...base, id: '01a22ce3-0000-7000-8000-00000000000b', roadNumber: '378299' };

const notSending = {
  async lookup() {
    return [];
  },
  async newKey(): Promise<string> {
    throw new CatalogError('server.catalog.failed', { status: 500 });
  },
  async submit(): Promise<never> {
    throw new CatalogError('server.catalog.failed', { status: 500 });
  },
  async status() {
    return [];
  },
  async checkName(): Promise<never> {
    throw new Error('unused');
  },
  async changeCredit(): Promise<never> {
    throw new Error('unused');
  },
  async sendPhoto(): Promise<never> {
    throw new Error('not used');
  },
  async photoStatus(): Promise<never> {
    throw new Error('not used');
  },
  async keyStatus(): Promise<never> {
    throw new CatalogError('server.catalog.failed', { status: 500 });
  },
  async submitSeries(): Promise<never> {
    throw new CatalogError('server.catalog.failed', { status: 500 });
  },
  async seriesStatus() {
    return [];
  },
  async barcodePrefixes() {
    return [];
  },
  async searchSeries() {
    return [];
  },
  async getSeries() {
    return null;
  },
};

function fakeCatalog(products: CatalogProduct[] = [base], opts: { fail?: boolean } = {}) {
  const searches: unknown[] = [];
  const gets: string[] = [];
  const client: CatalogClient = {
    ...notSending,
    async search(input) {
      if (opts.fail) throw new CatalogError('server.catalog.unreachable');
      searches.push(input);
      return products.filter((p) => !input.catalog || p.catalogNumber === input.catalog.replace(/\s/g, ''));
    },
    async get(id) {
      if (opts.fail) throw new CatalogError('server.catalog.unreachable');
      gets.push(id);
      return products.find((p) => p.id === id) ?? null;
    },
  };
  return { client, searches, gets };
}

async function world(catalog: CatalogClient, on = true) {
  const t = await ownerApp({ catalog });
  if (on) setInstallSetting(t.db, 'catalog.lookup', true);
  // Atlas and CN as they come from the shared lists (with the keys the catalog uses).
  const atlas = await body(t.send('POST', '/reference/manufacturer', { name: 'Atlas' }));
  t.db.update(schema.manufacturers).set({ globalKey: 'mfr:atlas' }).where(eq(schema.manufacturers.id, atlas.id)).run();
  const cn = await body(
    t.send('POST', '/reference/road_name', { name: 'Canadian National', reportingMark: 'CN', kind: 'class1' }),
  );
  t.db.update(schema.roadNames).set({ globalKey: 'road:cn' }).where(eq(schema.roadNames.id, cn.id)).run();
  return t;
}

async function connect(t: Awaited<ReturnType<typeof world>>, level: 'read' | 'write:draft' | 'write' = 'write:draft') {
  const made = createApiToken(t.db, {
    userId: t.userId,
    collectionId: t.collectionId,
    name: 'Claude',
    level,
    expiresInDays: null,
  });
  const token = made.token;
  const client = new Client({ name: 'test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8080/mcp'), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: (url, init) => Promise.resolve(t.app.request(String(url), init)),
  });
  await client.connect(transport);
  // biome-ignore lint/suspicious/noExplicitAny: tool results are JSON of varying shapes
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
    const res = await client.callTool({ name, arguments: args });
    const first = (res.content as { type: string; text: string }[])[0];
    let parsed: unknown;
    try {
      parsed = JSON.parse(first?.text ?? 'null');
    } catch {
      parsed = { message: first?.text };
    }
    return { ...(parsed as object), isError: res.isError ?? false };
  };
  return { client, call, tokenId: made.summary.id };
}

describe('lookup_catalog', () => {
  it('is offered only while catalog lookups are on, and only reads', async () => {
    const { client: catalog } = fakeCatalog();
    const off = await world(catalog, false);
    const names = (await (await connect(off, 'read')).client.listTools()).tools.map((x) => x.name);
    for (const n of MCP_CATALOG_TOOL_NAMES) expect(names).not.toContain(n);

    const on = await world(catalog);
    const { tools } = await (await connect(on, 'read')).client.listTools();
    const tool = tools.find((x) => x.name === 'lookup_catalog');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
  });

  it('finds products with names as the collection calls them, its credit and whether it is copied', async () => {
    const { client: catalog, searches } = fakeCatalog();
    const t = await world(catalog);
    const { call } = await connect(t, 'read');
    const r = await call('lookup_catalog', { catalogNumber: '50005840' });
    expect(searches).toEqual([{ catalog: '50005840', barcode: undefined, q: undefined }]);
    expect(r.products).toEqual([
      expect.objectContaining({
        catalogProductId: base.id,
        maker: 'Atlas',
        roadName: 'Canadian National',
        scale: 'scale:n', // not in this collection's list: the catalog's key
        roadNumber: '378211',
        barcodes: ['732304123456'],
        releases: [{ label: '2024 run', on: '2024-05-01', msrp: '$32.95' }],
        alreadyInYourCatalog: false,
        licence: 'CC-BY-4.0',
        credit: 'Atlas Model Railroad Co.',
      }),
    ]);
    // Filtered by maker: a maker the catalog doesn't know keeps everything and says so.
    expect((await call('lookup_catalog', { catalogNumber: '50005840', maker: 'Atlas' })).products).toHaveLength(1);
    // The maker goes with the search, so other makers can't fill the results first (review T4).
    expect(searches[1]).toMatchObject({ catalog: '50005840', maker: 'mfr:atlas' });
    const unknown = await call('lookup_catalog', { catalogNumber: '50005840', maker: 'Nobody' });
    expect(unknown.note).toMatch(/weren't filtered/);
    expect((await call('lookup_catalog', {})).isError).toBe(true);
  });

  it('says so when the catalog does not answer', async () => {
    const t = await world(fakeCatalog([base], { fail: true }).client);
    const { call } = await connect(t, 'read');
    const r = await call('lookup_catalog', { words: 'hopper' });
    expect(r.isError).toBe(true);
    expect(r.message).toMatch(/didn't answer/);
  });
});

describe('drafts lean on the catalog', () => {
  it('fills a draft from the product Claude picked, without creating a product', async () => {
    const { client: catalog } = fakeCatalog();
    const t = await world(catalog);
    const productsBefore = t.db.select().from(schema.products).all().length;
    const { call } = await connect(t);
    const r = await call('create_draft_items', { items: [{ catalogProductId: base.id, pricePaid: 30 }] });
    expect(r.isError).toBe(false);
    expect(r.created[0].communityCatalog).toMatchObject({ catalogProductId: base.id, found: 'the product you picked' });
    const item = await body(t.send('GET', `/items/${r.created[0].itemId}`));
    expect(item).toMatchObject({
      status: 'draft',
      productId: null,
      category: 'rolling_stock',
      name: 'Cylindrical covered hopper',
      deliveredRoadNumber: '378211',
    });
    expect(item.deliveredRoadNameId).not.toBeNull();
    expect(item.notes).toContain(`catalog id ${base.id}`);
    expect(item.notes).toContain('Atlas 50005840');
    expect(t.db.select().from(schema.products).all()).toHaveLength(productsBefore);
  });

  it('uses the copy the collection already has', async () => {
    const { client: catalog } = fakeCatalog();
    const t = await world(catalog);
    const copy = await body(t.send('POST', '/catalog/use', { id: base.id }));
    const { call } = await connect(t);
    const r = await call('create_draft_items', {
      items: [{ maker: 'Atlas', catalogNumber: '50005840', roadNumber: '378211' }],
    });
    expect(r.created[0].communityCatalog).toMatchObject({ found: 'matched by maker and catalog number' });
    const item = await body(t.send('GET', `/items/${r.created[0].itemId}`));
    expect(item.productId).toBe(copy.product.id);
    expect(item.notes).toContain('already in your collection');
  });

  it('matches by maker + catalog number only when there is one answer', async () => {
    const { client: catalog, searches } = fakeCatalog([base, second]);
    const t = await world(catalog);
    const { call } = await connect(t);
    const r = await call('create_draft_items', {
      items: [
        { maker: 'Atlas', catalogNumber: '50005840' }, // two road numbers: not guessed
        { maker: 'Atlas', catalogNumber: '50005840', roadNumber: '378299' },
        { maker: 'Kadee', catalogNumber: '5' }, // a maker with no catalog key: not asked
      ],
    });
    expect(searches).toHaveLength(1); // one search for the same maker + number
    expect(searches[0]).toEqual({ catalog: '50005840', maker: 'mfr:atlas' });
    expect(r.created[0].communityCatalog).toBeUndefined();
    expect(r.created[1].communityCatalog).toMatchObject({ catalogProductId: second.id });
    expect(r.created[2].communityCatalog).toBeUndefined();
  });

  it('does a draft order line by line, and never asks the catalog while lookups are off', async () => {
    const off = fakeCatalog();
    const t0 = await world(off.client, false);
    const r0 = await (await connect(t0)).call('create_draft_order', {
      orderedOn: '2026-12-01',
      lines: [{ catalogProductId: base.id, unitPrice: 30 }],
    });
    expect(r0.isError).toBe(false);
    expect(r0.catalogNotes[0]).toMatch(/turned off/);
    expect(off.gets).toEqual([]);
    expect(off.searches).toEqual([]);

    const { client: catalog } = fakeCatalog();
    const t = await world(catalog);
    const r = await (await connect(t)).call('create_draft_order', {
      orderedOn: '2026-12-01',
      lines: [
        { catalogProductId: base.id, quantity: 2, unitPrice: 30 },
        { name: 'Boxcar', unitPrice: 20 },
      ],
    });
    expect(r).toMatchObject({ items: 3, total: { minor: 8000 } });
    expect(r.communityCatalog).toEqual([expect.objectContaining({ line: 1, catalogProductId: base.id })]);
    const order = await body(t.send('GET', `/orders/${r.draftOrderId}`));
    const first = await body(t.send('GET', `/items/${order.lines[0].itemId}`));
    expect(first.name).toBe('Cylindrical covered hopper');
  });

  it('makes the drafts as typed when the catalog fails or has no such product', async () => {
    const t = await world(fakeCatalog([base], { fail: true }).client);
    const r = await (await connect(t)).call('create_draft_items', {
      items: [{ name: 'Hopper', maker: 'Atlas', catalogNumber: '50005840' }],
    });
    expect(r.isError).toBe(false);
    expect(r.catalogNotes[0]).toMatch(/didn't answer/);
    expect((await body(t.send('GET', `/items/${r.created[0].itemId}`))).name).toBe('Hopper');

    const t2 = await world(fakeCatalog().client);
    const r2 = await (await connect(t2)).call('create_draft_items', {
      items: [{ name: 'Hopper', catalogProductId: 'gone' }],
    });
    expect(r2.catalogNotes[0]).toMatch(/No product gone/);
    expect(r2.created[0].communityCatalog).toBeUndefined();
  });

  it('makes nothing when the token is revoked while the catalog answers (Codex review)', async () => {
    const holder: { revoke?: () => void } = {};
    const slow: CatalogClient = {
      ...fakeCatalog().client,
      async get(id) {
        holder.revoke?.();
        return id === base.id ? base : null;
      },
    };
    const t = await world(slow);
    const before = t.db.select().from(schema.items).all().length;
    const first = await connect(t);
    holder.revoke = () => revokeApiToken(t.db, t.userId, first.tokenId);
    const r = await first.call('create_draft_items', { items: [{ catalogProductId: base.id }] });
    expect(r.isError).toBe(true);
    expect(r.message).toMatch(/can no longer make drafts/);
    // A fresh token, revoked while its draft order waits on the catalog.
    const second = await connect(t);
    holder.revoke = () => revokeApiToken(t.db, t.userId, second.tokenId);
    const order = await second.call('create_draft_order', {
      orderedOn: '2026-12-01',
      lines: [{ catalogProductId: base.id }],
    });
    expect(order.isError).toBe(true);
    expect(order.message).toMatch(/can no longer make drafts/);
    expect(t.db.select().from(schema.items).all()).toHaveLength(before);
    expect(t.db.select().from(schema.orders).all()).toHaveLength(0);
  });

  it(`checks at most ${MAX_AUTO_SEARCHES} catalog numbers on its own`, async () => {
    const { client: catalog, searches } = fakeCatalog();
    const t = await world(catalog);
    const items = Array.from({ length: MAX_AUTO_SEARCHES + 3 }, (_, i) => ({ maker: 'Atlas', catalogNumber: `X${i}` }));
    const r = await (await connect(t)).call('create_draft_items', { items });
    expect(searches).toHaveLength(MAX_AUTO_SEARCHES);
    expect(r.catalogNotes[0]).toMatch(/Only the first/);
  });
});
