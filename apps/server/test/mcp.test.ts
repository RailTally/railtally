import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { schema } from '@railtally/db';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../src/auth/api-tokens.ts';
import { formatMoney, MCP_TOOL_NAMES } from '../src/mcp/tools.ts';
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

  it('works with a full write token too, but still offers nothing that writes', async () => {
    const t = await world();
    const { client } = await connect(t, tokenFor(t, 'write'));
    expect((await client.listTools()).tools).toHaveLength(MCP_TOOL_NAMES.length);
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

  it('formats money by currency', () => {
    expect(formatMoney(123456, 'USD')).toBe('$1,234.56');
    expect(formatMoney(1500, 'JPY')).toBe('¥1,500');
    expect(formatMoney(null, 'USD')).toBeNull();
  });
});
