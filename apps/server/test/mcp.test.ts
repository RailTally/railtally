import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createItem } from '@railtally/core';
import { schema } from '@railtally/db';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../src/auth/api-tokens.ts';
import { formatMoney, MCP_TOOL_NAMES } from '../src/mcp/tools.ts';
import { MCP_WRITE_TOOL_NAMES } from '../src/mcp/write-tools.ts';
import { body, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

type Owner = Awaited<ReturnType<typeof ownerApp>>;

/** A real MCP client talking to the app in-process, authenticated with `token`. */
async function connect(t: Owner, token: string) {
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
    return { ...JSON.parse(first?.text ?? 'null'), isError: res.isError ?? false };
  };
  return { client, call };
}

const tokenFor = (t: Owner, level: 'read' | 'write:draft' | 'write' = 'read', collectionId = t.collectionId) =>
  createApiToken(t.db, { userId: t.userId, collectionId, name: 'Claude', level, expiresInDays: null }).token;

/** A raw JSON-RPC POST to /mcp. */
const rpc = (t: Owner, headers: Record<string, string>, method = 'tools/list') =>
  t.app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }),
  });

/** Owner app with a small collection: a scale, a maker, a road, and items in several statuses. */
async function world() {
  const t = await ownerApp();
  const { send } = t;
  const ho = await body(send('POST', '/reference/scale', { name: 'HO', ratio: 87, gaugeMm: 16.5 }));
  const atlas = await body(send('POST', '/reference/manufacturer', { name: 'Atlas' }));
  const ns = await body(
    send('POST', '/reference/road_name', { name: 'Norfolk Southern', reportingMark: 'NS', kind: 'class1' }),
  );
  await body(send('POST', '/reference/road_name', { name: 'GATX', reportingMark: 'GATX', kind: 'leasing' }));
  const product = await body(
    send('POST', '/products', {
      category: 'rolling_stock',
      name: 'Hopper',
      manufacturerId: atlas.id,
      catalogNumber: '20 003 456',
      scaleId: ho.id,
    }),
  );
  const productId = product.product?.id ?? product.id;
  const item = (extra: Record<string, unknown>) =>
    body(send('POST', '/items', { productId, deliveredRoadNameId: ns.id, ...extra }));
  const owned = await item({ status: 'owned', deliveredRoadNumber: '06510' });
  await item({ status: 'owned', deliveredRoadNumber: '06510' });
  const pre = await item({
    status: 'preordered',
    deliveredRoadNumber: '1234',
    eta: { on: '2027-03-01', precision: 'month' },
  });
  const wish = await item({ status: 'wishlist', deliveredRoadNumber: '9999' });
  return { ...t, owned, pre, wish };
}

describe('MCP endpoint access', () => {
  it('lists exactly the read-only tools, and no name suggests writing', async () => {
    const t = await world();
    const { client } = await connect(t, tokenFor(t));
    const { tools } = await client.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());
    for (const tool of tools) {
      expect(tool.name).not.toMatch(
        /create|add|update|edit|delete|remove|set|write|import|reset|archive|restore|merge/i,
      );
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
    }
  });

  it('refuses a request without a token, even with a signed-in browser cookie', async () => {
    const t = await world();
    const none = await rpc(t, {});
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toMatch(/Bearer/);
    const cookie = await rpc(t, { cookie: t.cookie, origin: 'http://localhost:8080' });
    expect(cookie.status).toBe(401);
    expect(await body(cookie)).toMatchObject({ error: 'token_required' });
  });

  it('refuses an unknown token and a token without the read scope', async () => {
    const t = await world();
    expect((await rpc(t, { authorization: 'Bearer rt_nottherealthing' })).status).toBe(401);
    const token = tokenFor(t);
    t.db.update(schema.apiTokens).set({ scopes: [] }).where(eq(schema.apiTokens.userId, t.userId)).run();
    const res = await rpc(t, { authorization: `Bearer ${token}` });
    expect(res.status).toBe(403);
    expect(await body(res)).toMatchObject({ error: 'insufficient_scope' });
  });

  it("only ever sees the token's own collection", async () => {
    const t = await world();
    // A second collection for the same person, with its own item.
    const other = t.db
      .insert(schema.collections)
      .values({ name: 'Garden railway', baseCurrency: 'USD', createdBy: t.userId })
      .returning()
      .get();
    t.db.insert(schema.memberships).values({ collectionId: other.id, userId: t.userId, role: 'owner' }).run();
    const otherToken = tokenFor(t, 'read', other.id);
    const { call } = await connect(t, otherToken);
    expect((await call('search_items', { query: 'Hopper' })).count).toBe(0);
    expect((await call('check_owned', { roadNumber: '06510' })).answer).toBe('not_found');
    expect((await call('get_collection_stats')).counts.total).toBe(0);
    expect((await call('get_preorders')).count).toBe(0);

    // And a token whose owner has left that collection stops working entirely.
    t.db.delete(schema.memberships).where(eq(schema.memberships.collectionId, other.id)).run();
    expect((await rpc(t, { authorization: `Bearer ${otherToken}` })).status).toBe(401);
  });

  it('gives tokens that may write the draft-only write tools as well', async () => {
    const t = await world();
    for (const level of ['write:draft', 'write'] as const) {
      const { client } = await connect(t, tokenFor(t, level));
      const names = (await client.listTools()).tools.map((x) => x.name).sort();
      expect(names).toEqual([...MCP_TOOL_NAMES, ...MCP_WRITE_TOOL_NAMES].sort());
    }
  });
});

describe('MCP write tools (always drafts)', () => {
  it('drafts an order from a receipt, even with a full write token', async () => {
    const t = await world();
    const { call } = await connect(t, tokenFor(t, 'write'));
    const r = await call('create_draft_order', {
      retailer: 'Some Hobby Shop',
      orderNumber: 'A-77',
      orderedOn: '2026-11-20',
      lines: [
        { category: 'rolling_stock', name: 'Hopper', maker: 'Atlas', catalogNumber: '20 003 456', unitPrice: 30 },
        { category: 'rolling_stock', name: 'Boxcar', quantity: 2, unitPrice: 20 },
      ],
      shipping: 5,
    });
    expect(r.isError).toBe(false);
    expect(r).toMatchObject({ items: 3, total: { minor: 7500 }, notMatched: { retailer: 'Some Hobby Shop' } });
    const order = await body(t.send('GET', `/orders/${r.draftOrderId}`));
    expect(order.status).toBe('draft');
    const drafts = await call('list_drafts');
    expect(drafts.items).toHaveLength(3);
    expect(drafts.orders).toEqual([expect.objectContaining({ id: r.draftOrderId, orderNumber: 'A-77', lines: 3 })]);
  });

  it('adds draft items and fixes drafts, but never touches approved items', async () => {
    const t = await world();
    const { call } = await connect(t, tokenFor(t, 'write:draft'));
    const r = await call('create_draft_items', {
      items: [{ category: 'locomotive', name: 'GP38-2', maker: 'Atlas', intent: 'wishlist', maxPrice: 120 }],
    });
    const id = r.created[0].itemId;
    const item = await body(t.send('GET', `/items/${id}`));
    expect(item).toMatchObject({ status: 'draft', draftSource: 'mcp', wishlistMaxPriceMinor: 12000 });
    expect(item.notes).toContain('Meant to be: wishlist');
    expect((await call('update_draft_item', { itemId: id, roadNumber: '4001' })).isError).toBe(false);
    expect((await body(t.send('GET', `/items/${id}`))).deliveredRoadNumber).toBe('4001');
    const refused = await call('update_draft_item', { itemId: t.owned.id, roadNumber: '1' }).catch(() => null);
    expect(refused === null || refused.isError).toBe(true);
  });

  it('rounds a price the way the spreadsheet import does (TS-11)', async () => {
    const t = await world();
    const { call } = await connect(t, tokenFor(t, 'write:draft'));
    const r = await call('create_draft_items', {
      items: [
        { category: 'locomotive', name: 'GP38-2', pricePaid: 0.125 },
        { category: 'locomotive', name: 'SD40-2', intent: 'wishlist', maxPrice: 0.135 },
      ],
    });
    // Half to even: 12.5 cents is 12, 13.5 cents is 14 (Math.round made the first 13).
    expect((await body(t.send('GET', `/items/${r.created[0].itemId}`))).pricePaidMinor).toBe(12);
    expect((await body(t.send('GET', `/items/${r.created[1].itemId}`))).wishlistMaxPriceMinor).toBe(14);
  });

  it('adds a list of drafts all or nothing, so a retry never makes duplicates (L2 review E3)', async () => {
    const t = await world();
    const { call } = await connect(t, tokenFor(t, 'write:draft'));
    const before = (await call('list_drafts')).items.length;
    const r = await call('create_draft_items', {
      items: [
        { category: 'locomotive', name: 'GP38-2' },
        { category: 'locomotive', name: 'SD40-2', boughtOn: '2026-02-30' }, // no such day
      ],
    }).catch(() => null);
    expect(r === null || r.isError).toBe(true);
    expect((await call('list_drafts')).items).toHaveLength(before);
  });

  it('gives get_preorders details past the first 1000 preorders (L2 leftover)', async () => {
    const t = await world();
    const ctx = { collectionId: t.collectionId, actor: { kind: 'system' as const } };
    // 1000 newer preorders due later: the world's own preorder is listed first but sits on page 2.
    t.db.transaction((tx) => {
      for (let i = 0; i < 1000; i++)
        createItem(tx as unknown as typeof t.db, ctx, {
          category: 'rolling_stock',
          name: `Later ${i}`,
          status: 'preordered',
          eta: { on: '2030-01-01', precision: 'year' },
        });
    });
    const { call } = await connect(t, tokenFor(t, 'read'));
    const pre = await call('get_preorders', { limit: 1 });
    expect(pre.preorders[0]).toMatchObject({ itemId: t.pre.id, catalogNumber: '20 003 456' });
  }, 60_000);

  it('suggests a new preorder date that the user accepts in the app, never through a token', async () => {
    const t = await world();
    const { call } = await connect(t, tokenFor(t, 'write:draft'));
    const pre = await call('get_preorders');
    expect(pre.preorders[0]).toMatchObject({
      itemId: t.pre.id,
      expectedLabel: 'March 2027',
      catalogNumber: '20 003 456',
    });
    const r = await call('suggest_preorder_date', {
      itemId: t.pre.id,
      expected: 'Q3 2027',
      sourceUrl: 'https://example.com/schedule',
    });
    expect(r).toMatchObject({ suggested: 'Q3 2027' });
    expect((await call('get_preorders')).preorders[0].suggestedDate).toMatchObject({ label: 'Q3 2027' });
    const eta = await body(t.send('GET', `/items/${t.pre.id}/eta`));
    expect(eta.suggestion).toMatchObject({ label: 'Q3 2027' });
    // A token can't accept it; the signed-in person can.
    const asToken = await t.app.request(
      `/api/collections/${t.collectionId}/items/eta-suggestions/${eta.suggestion.id}/accept`,
      { method: 'POST', headers: { authorization: `Bearer ${tokenFor(t, 'write')}` } },
    );
    expect(asToken.status).toBe(403);
    await body(t.send('POST', `/items/eta-suggestions/${eta.suggestion.id}/accept`));
    expect((await body(t.send('GET', `/items/${t.pre.id}`))).etaOn).toBe('2027-07-01');
  });

  it('read-only tokens get no write tools', async () => {
    const t = await world();
    const { client } = await connect(t, tokenFor(t, 'read'));
    const names = (await client.listTools()).tools.map((x) => x.name);
    for (const w of MCP_WRITE_TOOL_NAMES) expect(names).not.toContain(w);
  });
});

describe('MCP tools', () => {
  it('search_items returns compact rows', async () => {
    const t = await world();
    const { call } = await connect(t, tokenFor(t));
    const r = await call('search_items', { query: 'NS 06510' });
    expect(r.count).toBe(2);
    expect(r.items[0]).toMatchObject({
      name: 'Hopper',
      maker: 'Atlas',
      catalogNumber: '20 003 456',
      scale: 'HO',
      road: 'NS 06510',
      status: 'owned',
    });
    expect((await call('search_items', { query: 'Atlas', status: ['wishlist'] })).count).toBe(1);
  });

  it('check_owned answers owned / preordered / wishlist / not_found, keeping leading zeros', async () => {
    const t = await world();
    const { call } = await connect(t, tokenFor(t));
    const owned = await call('check_owned', { roadName: 'NS', roadNumber: '06510' });
    expect(owned.answer).toBe('owned');
    expect(owned.matches).toHaveLength(2);
    expect((await call('check_owned', { roadNumber: '6510' })).answer).toBe('not_found');
    expect((await call('check_owned', { manufacturer: 'Atlas', catalogNumber: '20003456' })).answer).toBe('owned');
    expect((await call('check_owned', { roadNumber: '1234' })).answer).toBe('preordered');
    expect((await call('check_owned', { roadName: 'Norfolk Southern', roadNumber: '9999' })).answer).toBe('wishlist');
    expect((await call('check_owned', { roadName: 'GATX', roadNumber: '06510' })).answer).toBe('not_found');
    expect((await call('check_owned', { manufacturer: 'Atlas' })).isError).toBe(true);
  });

  it('get_collection_stats has value, counts and activity', async () => {
    const t = await world();
    const { call } = await connect(t, tokenFor(t));
    const s = await call('get_collection_stats');
    expect(s.currency).toBe('USD');
    expect(s.value.total.items).toBe(2);
    expect(s.counts).toMatchObject({ total: 4, byStatus: { owned: 2, preordered: 1, wishlist: 1 } });
    expect(s.recentActivity.length).toBeGreaterThan(0);
  });

  it('get_preorders lists the expected date and what is owed', async () => {
    const t = await world();
    const { call } = await connect(t, tokenFor(t));
    const p = await call('get_preorders');
    expect(p.count).toBe(1);
    expect(p.totalOwed).toEqual({ minor: 0, formatted: '$0.00' });
    expect(p.preorders[0]).toMatchObject({
      name: 'Hopper',
      road: 'Norfolk Southern 1234',
      expected: '2027-03-01',
      expectedPrecision: 'month',
      slipCount: 0,
    });
  });

  it('list_reference filters by name and road kind', async () => {
    const t = await world();
    const { call } = await connect(t, tokenFor(t));
    const leasing = await call('list_reference', { list: 'road_name', roadKind: 'leasing' });
    expect(leasing.entries).toEqual([
      expect.objectContaining({ name: 'GATX', reportingMark: 'GATX', kind: 'leasing' }),
    ]);
    const atlas = await call('list_reference', { list: 'manufacturer', name: 'atl' });
    expect(atlas.entries.map((e: { name: string }) => e.name)).toEqual(['Atlas']);
    expect(atlas.entries[0]).not.toHaveProperty('collectionId');
  });

  it('get_report runs the three reports', async () => {
    const t = await world();
    const { call } = await connect(t, tokenFor(t));
    const dup = await call('get_report', { report: 'duplicates' });
    expect(dup.groups).toHaveLength(1);
    expect(dup.groups[0].items).toHaveLength(2);
    expect(await call('get_report', { report: 'weights' })).toMatchObject({ underweight: [] });
    expect(await call('get_report', { report: 'wheelsets' })).toMatchObject({ groups: [] });
  });

  it('get_for_sale lists what is for sale with asking prices, never cost', async () => {
    const t = await world();
    const { send } = t;
    await body(
      send('PATCH', `/items/${t.owned.id}`, {
        version: t.owned.version,
        conditionGrade: 9,
        costStatus: 'paid',
        pricePaid: { amountMinor: 2000, currency: 'USD' },
        forSale: true,
        askingPrice: { amountMinor: 3200, currency: 'USD' },
        saleNote: 'Runs well',
      }),
    );
    const { call } = await connect(t, tokenFor(t));
    const r = await call('get_for_sale');
    expect(r.count).toBe(1);
    expect(r.totals).toEqual([{ currency: 'USD', items: 1, minor: 3200, formatted: '$32.00' }]);
    expect(r.items[0]).toMatchObject({
      itemId: t.owned.id,
      name: 'Hopper',
      maker: 'Atlas',
      saleNote: 'Runs well',
      asking: { minor: 3200, currency: 'USD', formatted: '$32.00' },
    });
    expect(r.items[0].condition).toBeTruthy();
    expect(JSON.stringify(r)).not.toContain('2000');
    expect((await call('get_for_sale', { category: 'locomotive' })).count).toBe(0);
  });

  it('get_service_due lists what is overdue or due soon, and never records a service', async () => {
    const t = await world();
    const { send } = t;
    const loco = await body(send('POST', '/items', { category: 'locomotive', status: 'owned', name: 'GP38-2' }));
    await send('POST', '/service/jobs', {
      name: 'Clean wheels',
      intervalMonths: 6,
      category: 'locomotive',
      startsOn: '2020-01-01',
    });
    const { client, call } = await connect(t, tokenFor(t));
    const r = await call('get_service_due');
    expect(r).toMatchObject({ count: 1, overdue: 1, dueSoon: 0 });
    expect(r.due[0]).toMatchObject({ itemId: loco.id, job: 'Clean wheels', timing: 'overdue', lastDone: null });
    expect((await call('get_service_due', { job: 'oil gears' })).count).toBe(0);
    expect(JSON.stringify((await client.listTools()).tools.map((x) => x.name))).not.toMatch(
      /record_service|add_service/,
    );
  });

  it('get_series lists series with progress and shows one place by place', async () => {
    const t = await world();
    const { send } = t;
    const mtl = await body(send('POST', '/reference/manufacturer', { name: 'Micro-Trains' }));
    const states = await body(send('POST', '/reference/series', { name: 'State Cars', manufacturerId: mtl.id }));
    await body(send('POST', '/reference/series', { name: 'Presidents' }));
    await body(send('POST', '/reference/series', { name: 'Old list', hidden: true }));
    await send('POST', `/series/${states.id}/entries/paste`, { text: '14 Ohio\n15 Louisiana\n16 Indiana' });
    await send('POST', `/series/${states.id}/entries`, { number: 'DC', label: 'District', kind: 'special' });
    const car = async (name: string, number: string, statuses: string[]) => {
      const { product } = await body(
        send('POST', '/products', { category: 'rolling_stock', name, catalogNumber: `025 00 ${number}` }),
      );
      for (const status of statuses) await body(send('POST', '/items', { productId: product.id, status }));
      await body(send('PUT', `/products/${product.id}/series/${states.id}`, { number }));
    };
    await car('Ohio', '14', ['owned', 'owned', 'sold']);
    await car('Louisiana', '15', ['preordered']);

    const { call } = await connect(t, tokenFor(t));
    const all = await call('get_series');
    expect(all.series.map((s: { name: string }) => s.name)).toEqual(['Presidents', 'State Cars']);
    expect(all.hiddenNotShown).toBe(1);
    expect(all.series[1]).toMatchObject({
      maker: 'Micro-Trains',
      mainRun: { summary: '1 of 3', onOrder: 1, missing: 1, extras: 1 },
      specials: { summary: '0 of 1' },
    });
    expect((await call('get_series', { includeHidden: true })).count).toBe(3);

    const one = await call('get_series', { series: 'state cars' });
    expect(one.name).toBe('State Cars');
    expect(one.places.map((p: { place: string; state: string }) => [p.place, p.state])).toEqual([
      ['#14 Ohio', 'have'],
      ['#15 Louisiana', 'on_order'],
      ['#16 Indiana', 'missing'],
      ['#DC District', 'missing'],
    ]);
    expect(one.places[0]).toMatchObject({
      owned: 2,
      extras: 1,
      catalogEntries: [{ name: 'Ohio', catalogNumber: '025 00 14', owned: 2 }],
    });
    expect(one.places[1].catalogEntries[0]).toMatchObject({ owned: 0, preordered: 1 });
    expect(one.places[3].special).toBe(true);

    const missing = await call('get_series', { series: states.id, state: ['missing'] });
    expect(missing.places.map((p: { place: string }) => p.place)).toEqual(['#16 Indiana', '#DC District']);
    expect(missing.placesShown).toBe('2 of 4 (state: missing)');
    expect(missing.page).toBeUndefined();

    // A long list comes in pages, with no place left out or shown twice.
    const first = await call('get_series', { series: states.id, limit: 3 });
    expect(first.page).toEqual({ offset: 0, shown: 3, of: 4, nextOffset: 3 });
    const rest = await call('get_series', { series: states.id, limit: 3, offset: first.page.nextOffset });
    expect(rest.page).toEqual({ offset: 3, shown: 1, of: 4 });
    expect([...first.places, ...rest.places].map((p: { place: string }) => p.place)).toEqual(
      one.places.map((p: { place: string }) => p.place),
    );

    // Part of a name may match more than one: Claude is asked to pick.
    await body(send('POST', '/reference/series', { name: 'State Cars (reruns)' }));
    expect((await call('get_series', { series: 'state' })).matches).toHaveLength(2);
    expect((await call('get_series', { series: 'State Cars' })).name).toBe('State Cars');
    const none = await call('get_series', { series: 'Christmas' });
    expect(none.isError).toBe(true);
    expect(none.error).toMatch(/No series matches/);
    // The list it offers leaves hidden series out, unless asked for them.
    expect(none.series).not.toContain('Old list');
    expect((await call('get_series', { series: 'Christmas', includeHidden: true })).series).toContain('Old list');

    // A hidden maker still names its series, and spaces around the name don't matter.
    await send('PATCH', `/reference/manufacturer/${mtl.id}`, { hidden: true, version: mtl.version });
    const again = await call('get_series', { series: '  State Cars  ' });
    expect(again.name).toBe('State Cars');
    expect(again.maker).toBe('Micro-Trains');
  });

  it('formats money by currency', () => {
    expect(formatMoney(123456, 'USD')).toBe('$1,234.56');
    expect(formatMoney(1500, 'JPY')).toBe('¥1,500');
    expect(formatMoney(null, 'USD')).toBeNull();
  });
});
