import { applySeed, type CatalogProduct, type SeedSet } from '@railtally/core';
import { schema } from '@railtally/db';
import { CATEGORIES } from '@railtally/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { type CatalogClient, CatalogError, catalogClient } from '../src/catalog-client.ts';
import { loadSeedSet } from '../src/seed.ts';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const product: CatalogProduct = {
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
  reportingMark: null,
  carTypeKey: null,
  prototypeModelKey: null,
  trackSystemKey: null,
  piecesPerPack: 1,
  isKit: false,
  releases: [],
  identifiers: [],
  contents: [],
  licence: 'CC0-1.0',
  credit: null,
};

/** Sending isn't used by these tests (catalog-send.test.ts covers it). */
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

function fakeCatalog(opts: { fail?: boolean } = {}): CatalogClient & { searches: unknown[] } {
  const searches: unknown[] = [];
  return {
    ...notSending,
    searches,
    async search(input) {
      if (opts.fail) throw new CatalogError('server.catalog.unreachable');
      searches.push(input);
      return [product];
    },
    async get(id) {
      if (opts.fail) throw new CatalogError('server.catalog.unreachable');
      return id === product.id ? product : null;
    },
  };
}

const ORIGIN = { origin: 'http://localhost:8080' };

describe('community catalog lookups', () => {
  it('are off until an administrator turns them on', async () => {
    const t = await ownerApp({ catalog: fakeCatalog() });
    const res = await t.send('GET', '/catalog/search?catalog=5840');
    expect(res.status).toBe(409);
    expect((await body(res)).error).toBe('catalog_off');
    expect((await body(t.send('GET', '/settings'))).install.catalogLookup).toBe(false);

    const on = await t.app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { ...ORIGIN, cookie: t.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ catalogLookup: true }),
    });
    expect(await body(on)).toEqual({
      onlineLookup: false,
      catalogLookup: true,
      catalogSubmit: false,
      updateCheck: false,
    });
    expect((await t.send('GET', '/catalog/search?catalog=5840')).status).toBe(200);
  });

  it('search, then use: copies the product once and links it', async () => {
    const catalog = fakeCatalog();
    const t = await ownerApp({ catalog });
    await t.app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { ...ORIGIN, cookie: t.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ catalogLookup: true }),
    });
    const found = await body(t.send('GET', '/catalog/search?catalog=5840'));
    expect(catalog.searches).toEqual([{ catalog: '5840', barcode: undefined, q: undefined }]);
    expect(found.items[0]).toMatchObject({ id: product.id, localProductId: null });

    const used = await body(t.send('POST', '/catalog/use', { id: product.id }));
    expect(used.product).toMatchObject({ source: 'community', communityId: product.id, catalogNumberRaw: '50005840' });
    const again = await body(t.send('POST', '/catalog/use', { id: product.id }));
    expect(again.product.id).toBe(used.product.id);
    const after = await body(t.send('GET', '/catalog/search?catalog=5840'));
    expect(after.items[0].localProductId).toBe(used.product.id);

    expect((await t.send('POST', '/catalog/use', { id: 'gone' })).status).toBe(404);
    expect((await t.send('GET', '/catalog/search')).status).toBe(400);
  });

  it('asks the catalog nothing for a barcode with letters (Codex review of c1da3fc)', async () => {
    const catalog = fakeCatalog();
    const t = await ownerApp({ catalog });
    await t.app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { ...ORIGIN, cookie: t.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ catalogLookup: true }),
    });
    expect(await body(t.send('GET', '/catalog/search?barcode=AB-5840'))).toEqual({ items: [] });
    expect(await body(t.send('GET', '/catalog/search?barcode=--'))).toEqual({ items: [] });
    expect(catalog.searches).toEqual([]);
  });

  it('keeps to one category when asked, and refuses another before copying (Codex review)', async () => {
    const catalog = fakeCatalog();
    const t = await ownerApp({ catalog });
    await t.app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { ...ORIGIN, cookie: t.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ catalogLookup: true }),
    });
    expect((await body(t.send('GET', '/catalog/search?catalog=5840&category=locomotive'))).items).toEqual([]);
    expect(catalog.searches.at(-1)).toMatchObject({ category: 'locomotive' });
    expect((await body(t.send('GET', '/catalog/search?catalog=5840&category=rolling_stock'))).items).toHaveLength(1);
    expect((await t.send('GET', '/catalog/search?catalog=5840&category=meadow')).status).toBe(400);
    const refused = await t.send('POST', '/catalog/use', { id: product.id, category: 'locomotive' });
    expect(refused.status).toBe(400);
    expect((await body(refused)).message).toMatch(/different kind/);
    expect(t.db.select().from(schema.products).all()).toHaveLength(0);
    const ok = await body(t.send('POST', '/catalog/use', { id: product.id, category: 'rolling_stock' }));
    // A copy recategorised since is judged as it is now, not as the catalog has it.
    t.db.update(schema.products).set({ category: 'locomotive' }).where(eq(schema.products.id, ok.product.id)).run();
    const stale = await t.send('POST', '/catalog/use', { id: product.id, category: 'rolling_stock' });
    expect(stale.status).toBe(400);
    expect((await t.send('POST', '/catalog/use', { id: product.id, category: 'locomotive' })).status).toBe(200);
  });

  it('reports a catalog that can’t be reached', async () => {
    const t = await ownerApp({ catalog: fakeCatalog({ fail: true }) });
    await t.app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { ...ORIGIN, cookie: t.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ catalogLookup: true }),
    });
    const res = await t.send('GET', '/catalog/search?q=hopper');
    expect(res.status).toBe(502);
    expect((await body(res)).message).toMatch(/couldn't be reached/);
  });
});

describe('barcode prefix guesses (the maintainer, 2026-12-16)', () => {
  const RULES = [
    {
      prefix: '0022899',
      length: 13,
      manufacturerKey: 'mfr:bachmann',
      scaleKeys: [],
      numberStart: 7,
      numberLength: 5,
      numberFormat: null,
    },
    {
      prefix: '0',
      length: 10,
      manufacturerKey: 'mfr:micro-trains',
      scaleKeys: ['scale:n'],
      numberStart: 0,
      numberLength: 8,
      numberFormat: '### ## ###',
    },
    // A maker this collection doesn't have is left out.
    {
      prefix: '0999999',
      length: 13,
      manufacturerKey: 'mfr:nobody',
      scaleKeys: [],
      numberStart: null,
      numberLength: null,
      numberFormat: null,
    },
  ];
  const withRules = (opts: { fail?: boolean } = {}) => {
    let asked = 0;
    const catalog: CatalogClient = {
      ...fakeCatalog(),
      async barcodePrefixes() {
        asked++;
        if (opts.fail) throw new CatalogError('server.catalog.unreachable');
        return RULES;
      },
    };
    return { catalog, asked: () => asked };
  };
  const turnOn = (t: Awaited<ReturnType<typeof ownerApp>>) =>
    t.app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { ...ORIGIN, cookie: t.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ catalogLookup: true }),
    });

  it('suggests the maker and number, asking the catalog for the rules once a week', async () => {
    const { catalog, asked } = withRules();
    const t = await ownerApp({ catalog });
    applySeed(t.db, t.collectionId, loadSeedSet() as SeedSet, undefined, { regions: ['north_america'] });
    expect((await t.send('GET', '/catalog/barcode-guess?code=022899136059')).status).toBe(409);
    expect(asked()).toBe(0);
    await turnOn(t);
    const found = await body(t.send('GET', '/catalog/barcode-guess?code=022899136059'));
    expect(found.guess).toMatchObject({ manufacturerName: 'Bachmann', productNumber: '13605', scaleId: null });
    const mtl = await body(t.send('GET', '/catalog/barcode-guess?code=0210038800'));
    expect(mtl.guess).toMatchObject({
      manufacturerName: 'Micro-Trains Line',
      scaleName: 'N',
      productNumber: '021 00 388',
    });
    expect((await body(t.send('GET', '/catalog/barcode-guess?code=0999999000017'))).guess).toBeNull();
    expect((await body(t.send('GET', '/catalog/barcode-guess?code=012345678905'))).guess).toBeNull();
    expect(asked()).toBe(1);
    expect((await t.send('GET', '/catalog/barcode-guess')).status).toBe(400);

    // Show mode's offline copy carries them too.
    const snap = await body(t.send('GET', '/show-snapshot'));
    expect(snap.barcodePrefixes.map((r: { manufacturerName: string }) => r.manufacturerName)).toEqual([
      'Bachmann',
      'Micro-Trains Line',
    ]);
    expect(asked()).toBe(1);
    // Loading the full seed takes about 2 s alone, past 5 s while the whole suite runs.
  }, 20_000);

  it('keeps working without the catalog, and waits an hour before asking again', async () => {
    const { catalog, asked } = withRules({ fail: true });
    const t = await ownerApp({ catalog });
    await turnOn(t);
    const res = await t.send('GET', '/catalog/barcode-guess?code=022899136059');
    expect(res.status).toBe(200);
    expect((await body(res)).guess).toBeNull();
    await t.send('GET', '/catalog/barcode-guess?code=022899136059');
    expect(asked()).toBe(1);
    expect((await body(t.send('GET', '/show-snapshot'))).barcodePrefixes).toEqual([]);
  });
});

describe('catalog client', () => {
  it('sends only the search, and refuses an answer it can’t read', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fake = (answer: unknown, status = 200) =>
      (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
        return new Response(JSON.stringify(answer), { status });
      }) as typeof fetch;
    const ok = catalogClient('https://catalog.example/', fake({ products: [product] }));
    expect(await ok.search({ catalog: '50005840' })).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://catalog.example/api/v1/products?catalog=50005840&limit=25');
    expect(calls[0]?.headers['user-agent']).toBe('RailTally');
    // It says which categories it knows, so the catalog maps newer ones to accessory.
    expect(calls[0]?.headers['x-railtally-categories']).toBe(CATEGORIES.join(','));

    const bad = catalogClient('https://catalog.example', fake({ products: [{ id: 1 }] }));
    await expect(bad.search({ q: 'x' })).rejects.toThrow(/couldn't be read/);
    // One product it can't read (a category from a newer catalog) is left out, not the search.
    const mixed = catalogClient(
      'https://catalog.example',
      fake({ products: [product, { ...product, id: 'p-future', category: 'meadow' }] }),
    );
    expect((await mixed.search({ q: 'x' })).map((p) => p.id)).toEqual([product.id]);
    await expect(
      catalogClient('https://catalog.example', fake({ products: 'nope' })).search({ q: 'x' }),
    ).rejects.toThrow(/couldn't be read/);
    expect(await catalogClient('https://catalog.example', fake({ products: [] })).search({ q: 'x' })).toEqual([]);
    const missing = catalogClient('https://catalog.example', fake({ error: 'not_found' }, 404));
    expect(await missing.get('nope')).toBeNull();
    const busy = catalogClient('https://catalog.example', fake({}, 429));
    await expect(busy.search({ q: 'x' })).rejects.toThrow(/busy/);
    // A catalog without the lookup (an older version) says so in plain words, with a message key.
    const older = catalogClient('https://catalog.example', fake({ error: 'not_found' }, 404));
    const notOffered = await older.lookup([{ maker: 'atlas', catalog: '1', road: null }]).catch((e) => e);
    expect(notOffered).toBeInstanceOf(CatalogError);
    expect(notOffered.key).toBe('server.catalog.notOffered');
    expect(notOffered.message).toMatch(/can't do this yet/);
    // Searches too: an older catalog without series search isn't "unreadable" (Antigravity P8).
    for (const search of [() => older.searchSeries({ q: 'state' }), () => older.search({ q: 'x' })]) {
      expect(((await search().catch((e) => e)) as CatalogError).key).toBe('server.catalog.notOffered');
    }
    expect(await older.getSeries('nope')).toBeNull();
    const broken = await catalogClient('https://catalog.example', fake({}, 500))
      .lookup([{ maker: 'atlas', catalog: '1', road: null }])
      .catch((e) => e);
    expect(broken.message).toBe('The community catalog had a problem (error 500). Try again later.');
  });
});

describe('using a community pack (§13 2026-12-11, T7)', () => {
  it('fetches every piece it holds, past 50, and copies them with it', async () => {
    const pieces = Array.from({ length: 60 }, (_, i) => ({
      ...product,
      id: `01a22ce3-0000-7000-8000-${String(i + 100).padStart(12, '0')}`,
      catalogNumber: `P-${i}`,
      name: `Piece ${i}`,
      roadNumber: null,
    }));
    const pack = {
      ...product,
      id: '01a22ce3-0000-7000-8000-0000000000ff',
      catalogNumber: 'SET-1',
      name: 'Big set',
      roadNumber: null,
      contents: pieces.map((p) => ({ productId: p.id, catalogNumber: p.catalogNumber, name: p.name, quantity: 1 })),
    };
    const asked: string[] = [];
    const catalog: CatalogClient = {
      ...notSending,
      async search() {
        return [pack];
      },
      async get(id) {
        asked.push(id);
        return [pack, ...pieces].find((p) => p.id === id) ?? null;
      },
    };
    const t = await ownerApp({ catalog });
    await t.app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { ...ORIGIN, cookie: t.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ catalogLookup: true }),
    });
    const used = await body(t.send('POST', '/catalog/use', { id: pack.id }));
    expect(asked).toHaveLength(61);
    expect(used.product.contents).toHaveLength(60);
  });

  it('uses the pieces a catalog sends with the pack: one request (review of e8757bb)', async () => {
    const piece = { ...product, id: '01a22ce3-0000-7000-8000-000000000201', catalogNumber: 'P-1', name: 'Piece' };
    const pack = {
      ...product,
      id: '01a22ce3-0000-7000-8000-0000000002ff',
      catalogNumber: 'SET-2',
      name: 'Small set',
      contents: [{ productId: piece.id, catalogNumber: 'P-1', name: 'Piece', quantity: 2 }],
      pieces: [piece],
    };
    // A bundled piece that can't be read is asked for on its own instead.
    const broken = { ...pack, id: '01a22ce3-0000-7000-8000-0000000003ff', pieces: [null, { id: piece.id }] };
    const asked: string[] = [];
    const catalog: CatalogClient = {
      ...notSending,
      async search() {
        return [pack];
      },
      async get(id) {
        asked.push(id);
        return [pack, broken, piece].find((p) => p.id === id) ?? null;
      },
    };
    const t = await ownerApp({ catalog });
    await t.app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { ...ORIGIN, cookie: t.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ catalogLookup: true }),
    });
    const used = await body(t.send('POST', '/catalog/use', { id: pack.id }));
    expect(asked).toEqual([pack.id]);
    expect(used.product.contents).toMatchObject([{ childName: 'Piece', quantity: 2 }]);
    asked.length = 0;
    const fixed = await body(t.send('POST', '/catalog/use', { id: broken.id }));
    expect(asked).toEqual([broken.id, piece.id]);
    expect(fixed.product.contents).toMatchObject([{ childName: 'Piece', quantity: 2 }]);
  });

  it('answers a track pack RailTally can’t hold with a clean 400, copying nothing (K6)', async () => {
    const track: CatalogProduct = { ...product, category: 'track', roadNameKey: null, roadNumber: null };
    const piece = { ...track, id: '01a22ce3-0000-7000-8000-000000000401', catalogNumber: '20-000', name: 'Straight' };
    const pack = {
      ...track,
      id: '01a22ce3-0000-7000-8000-0000000004ff',
      catalogNumber: '20-091',
      name: 'Variety',
      piecesPerPack: 4,
      contents: [{ productId: piece.id, catalogNumber: '20-000', name: 'Straight', quantity: 4 }],
      pieces: [piece],
    };
    const catalog: CatalogClient = {
      ...notSending,
      async search() {
        return [pack];
      },
      async get(id) {
        return [pack, piece].find((p) => p.id === id) ?? null;
      },
    };
    const t = await ownerApp({ catalog });
    await t.app.request('/api/admin/settings', {
      method: 'PUT',
      headers: { ...ORIGIN, cookie: t.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ catalogLookup: true }),
    });
    const res = await t.send('POST', '/catalog/use', { id: pack.id });
    expect(res.status).toBe(400);
    expect((await body(res)).error).toBe('validation_failed');
    expect(t.db.select().from(schema.products).all()).toHaveLength(0);
  });
});
