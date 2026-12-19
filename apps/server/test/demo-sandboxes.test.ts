import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countCollectionRows, getInstallSetting, setInstallSetting } from '@railtally/core';
import { demoSandboxes, demoVisits, sessions, users } from '@railtally/db/schema';
import { eq, isNull } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANONYMOUS_BODY_BYTES } from '../src/app.ts';
import type { DemoConfig } from '../src/config.ts';
import { allowed, createDemo, DEMO_MAX_FILES, HourlyCounter } from '../src/demo-sandboxes.ts';
import type { PlaceLookup } from '../src/demo-visits.ts';
import { FileStore } from '../src/files/store.ts';
import { silentLogger } from '../src/logger.ts';
import { loadSeedSet } from '../src/seed.ts';
import { startServer } from '../src/server.ts';
import {
  body,
  cleanups,
  cookieHeader,
  cookiesFrom,
  json,
  runCleanups,
  SETUP_TOKEN,
  tempConfig,
  testApp,
} from './helpers.ts';

afterEach(runCleanups);

const ORIGIN = { origin: 'http://localhost:8080' };

function demoApp(config: Partial<DemoConfig> = {}, place?: PlaceLookup, placeTimeoutMs?: number) {
  const dir = mkdtempSync(join(tmpdir(), 'rt-demo-files-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const files = new FileStore(dir);
  const demo = createDemo({
    config: { maxSandboxes: 50, idleMinutes: 120, maxHours: 24, perHour: 10, pool: 0, geoFile: '', ...config },
    refillDelayMs: 0,
    files,
    seed: loadSeedSet(),
    log: silentLogger,
    place,
    placeTimeoutMs,
  });
  cleanups.push(() => demo.stop());
  const t = testApp({}, { demo, files });
  /** "Try the demo" from a visitor (optionally with their cookie and address). */
  const start = (cookie?: string, peer = '198.51.100.20') =>
    t.app.request('/demo/start', {
      method: 'POST',
      headers: { ...ORIGIN, 'x-test-peer': peer, ...(cookie ? { cookie } : {}) },
    });
  return { ...t, demo, files, start };
}

const collectionOf = (res: Response) => /\/c\/([^/]+)$/.exec(res.headers.get('location') ?? '')?.[1] ?? '';

describe('demo sandboxes', { timeout: 120_000 }, () => {
  it('gives a visitor their own filled collection and signs them in', async () => {
    const { app, start } = demoApp();
    const res = await start();
    expect(res.status).toBe(303);
    const collectionId = collectionOf(res);
    expect(collectionId).not.toBe('');
    const cookie = cookieHeader(cookiesFrom(res));

    const status = await body(app.request('/api/auth/status', { headers: { cookie } }));
    expect(status.demo.enabled).toBe(true);
    expect(status.demo.sandbox.idleMinutes).toBe(120);
    expect(status.user.isInstanceAdmin).toBe(false);

    const items = await body(app.request(`/api/collections/${collectionId}/items?limit=1000`, { headers: { cookie } }));
    expect(items.items.length).toBeGreaterThan(50);

    // A second visitor gets a different collection and can't see the first.
    const other = await start(undefined, '198.51.100.21');
    const otherCookie = cookieHeader(cookiesFrom(other));
    expect(collectionOf(other)).not.toBe(collectionId);
    const peek = await app.request(`/api/collections/${collectionId}/items`, { headers: { cookie: otherCookie } });
    expect(peek.status).toBe(404);
  });

  it('keeps visitors out of tokens, admin, invites, people, transfers and new collections', async () => {
    const { app, start } = demoApp();
    const res = await start();
    const cookie = cookieHeader(cookiesFrom(res));
    const id = collectionOf(res);
    const headers = { ...ORIGIN, cookie };
    const refused = [
      app.request('/api/tokens', json({ name: 'x', scopes: ['read'], collectionId: id }, headers)),
      app.request('/api/collections', json({ name: 'Another', baseCurrency: 'USD' }, headers)),
      app.request(`/api/collections/${id}/invites`, json({ role: 'editor' }, headers)),
      // The real transfer routes live under /items (L2 review A2).
      app.request(`/api/collections/${id}/items/transfer`, json({}, headers)),
      app.request(`/api/collections/${id}/items/transfer-check`, json({}, headers)),
      app.request(`/api/collections/${id}/items/transfer-export`, json({}, headers)),
      app.request(`/api/collections/${id}/items/transfer-import`, json({}, headers)),
      app.request('/api/admin/settings', {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'application/json' },
        body: '{}',
      }),
      app.request('/api/me/password', json({ current: 'x', next: 'y' }, headers)),
      app.request('/mcp', json({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers)),
    ];
    for (const r of await Promise.all(refused)) {
      expect(r.status).toBe(403);
      expect((await body(r)).error).toBe('demo_limit');
    }
    // Their own collection works as usual.
    const item = await app.request(
      `/api/collections/${id}/items`,
      json({ category: 'accessory', name: 'Visitor test item', status: 'owned' }, headers),
    );
    expect(item.status).toBe(201);
  });

  it('"Start over" replaces the old sandbox; expired and idle ones are swept', async () => {
    const { app, db, demo, start } = demoApp();
    const first = await start();
    const firstId = collectionOf(first);
    const cookie = cookieHeader(cookiesFrom(first));
    const again = await start(cookie);
    expect(collectionOf(again)).not.toBe(firstId);
    expect(countCollectionRows(db, firstId)).toBe(0);

    const keep = collectionOf(await start(undefined, '198.51.100.30'));
    const old = collectionOf(await start(undefined, '198.51.100.31'));
    db.update(demoSandboxes).set({ expiresAt: 1 }).where(eq(demoSandboxes.collectionId, old)).run();
    expect(await demo.sweep(db)).toBe(1);
    expect(countCollectionRows(db, old)).toBe(0);
    expect(countCollectionRows(db, keep)).toBeGreaterThan(0);
    // Idle: nobody has used it for longer than the idle time.
    expect(await demo.sweep(db, Date.now() + 121 * 60 * 1000)).toBe(2);
    expect(db.select().from(users).all()).toHaveLength(0);
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    const status = await body(app.request('/api/auth/status', { headers: { cookie } }));
    expect(status.user).toBeNull();
  });

  it('keeps a sandbox in use under a short idle time (Codex review #41)', async () => {
    const { app, db, demo, start } = demoApp({ idleMinutes: 20 });
    const res = await start();
    const cookie = cookieHeader(cookiesFrom(res));
    // Every visit is recorded, even one a minute after the last (Codex review of eb42526).
    db.update(sessions)
      .set({ lastSeenAt: Date.now() - 60 * 1000 })
      .run();
    await app.request('/api/auth/status', { headers: { cookie } });
    const seen = db.select().from(sessions).get()?.lastSeenAt ?? 0;
    expect(Date.now() - seen).toBeLessThan(10 * 1000);
    expect(await demo.sweep(db, Date.now() + 19 * 60 * 1000)).toBe(0);
    expect(await demo.sweep(db, Date.now() + 21 * 60 * 1000)).toBe(1);
  });

  it('says busy when full, and limits new sandboxes per visitor', async () => {
    const full = demoApp({ maxSandboxes: 1 });
    await full.start(undefined, '198.51.100.40');
    const busy = await full.start(undefined, '198.51.100.41');
    expect(busy.headers.get('location')).toBe('/?demo=busy');

    // Two at the same moment: the one still being filled counts (Codex review #40).
    const race = demoApp({ maxSandboxes: 1 });
    const both = await Promise.all([race.start(undefined, '198.51.100.42'), race.start(undefined, '198.51.100.43')]);
    expect(both.map((r) => r.headers.get('location')?.startsWith('/c/')).sort()).toEqual([false, true]);
    expect(race.db.select().from(demoSandboxes).all()).toHaveLength(1);

    const limited = demoApp({ perHour: 1 });
    expect((await limited.start(undefined, '198.51.100.50')).headers.get('location')).toMatch(/^\/c\//);
    expect((await limited.start(undefined, '198.51.100.50')).headers.get('location')).toBe('/?demo=too_many');
  });

  it('hands out a ready sandbox from the pool, starts its clock then, and makes a replacement', async () => {
    const { app, db, demo, start } = demoApp({ pool: 2 });
    const ready = () => db.select().from(demoSandboxes).where(isNull(demoSandboxes.claimedAt)).all();
    await demo.refill(db);
    const waiting = ready();
    expect(waiting).toHaveLength(2);
    // Nobody can be signed in to a waiting sandbox.
    expect(db.select().from(sessions).all()).toHaveLength(0);

    const before = Date.now();
    const res = await start();
    const id = collectionOf(res);
    expect(waiting.map((s) => s.collectionId)).toContain(id);
    const claimed = db.select().from(demoSandboxes).where(eq(demoSandboxes.collectionId, id)).get();
    expect(claimed?.claimedAt).toBeGreaterThanOrEqual(before);
    expect(claimed?.expiresAt).toBeGreaterThanOrEqual(before + 24 * 60 * 60 * 1000);
    const cookie = cookieHeader(cookiesFrom(res));
    const items = await body(app.request(`/api/collections/${id}/items?limit=1000`, { headers: { cookie } }));
    expect(items.items.length).toBeGreaterThan(50);

    // The replacement is made shortly after (0 ms in tests).
    await new Promise((r) => setTimeout(r, 10));
    await demo.refill(db);
    expect(ready()).toHaveLength(2);

    // Idle time only counts once a visitor has it; waiting ones go at their hard limit.
    expect(await demo.sweep(db, Date.now() + 121 * 60 * 1000)).toBe(1);
    await demo.refill(db);
    expect(ready()).toHaveLength(2);
    db.update(demoSandboxes).set({ expiresAt: 1 }).where(isNull(demoSandboxes.claimedAt)).run();
    expect(await demo.sweep(db)).toBe(2);
    await demo.refill(db);
    expect(ready()).toHaveLength(2);
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('never fills the pool past the most sandboxes allowed, and still serves a full pool', async () => {
    const { db, demo, start } = demoApp({ pool: 3, maxSandboxes: 2 });
    await demo.refill(db);
    expect(db.select().from(demoSandboxes).all()).toHaveLength(2);
    // Taking a ready one doesn't add a sandbox, so it works even at the limit.
    expect((await start(undefined, '198.51.100.60')).headers.get('location')).toMatch(/^\/c\//);
    expect((await start(undefined, '198.51.100.61')).headers.get('location')).toMatch(/^\/c\//);
    expect((await start(undefined, '198.51.100.62')).headers.get('location')).toBe('/?demo=busy');
  });

  it('counts a visit by place, never keeping the address; Start over is not a new visit', async () => {
    const asked: string[] = [];
    const { db, start } = demoApp({}, async (address) => {
      asked.push(address);
      return address === '198.51.100.70' ? { country: 'CA', region: 'Ontario' } : null;
    });
    const first = await start(undefined, '198.51.100.70');
    await start(cookieHeader(cookiesFrom(first)), '198.51.100.70'); // Start over
    await start(undefined, '198.51.100.71');
    await vi.waitFor(() => expect(db.select().from(demoVisits).all()).toHaveLength(2));
    expect(asked).toEqual(['198.51.100.70', '198.51.100.71']);
    const rows = db.select().from(demoVisits).all();
    expect(
      rows
        .map(({ country, region, count }) => ({ country, region, count }))
        .sort((a, b) => a.country.localeCompare(b.country)),
    ).toEqual([
      { country: '', region: '', count: 1 },
      { country: 'CA', region: 'Ontario', count: 1 },
    ]);
    expect(JSON.stringify(db.$client.prepare('select * from demo_visits').all())).not.toMatch(/198\.51/);
  });

  it('a lookup that never answers still counts the visit, and drain waits for it', async () => {
    const { db, demo, start } = demoApp({}, () => new Promise(() => {}), 30);
    await start(undefined, '198.51.100.72');
    await demo.drain();
    expect(db.select({ country: demoVisits.country, count: demoVisits.count }).from(demoVisits).all()).toEqual([
      { country: '', count: 1 },
    ]);
  });

  it('uploads sent at once never take a visitor past the file limit (Codex adversarial review 2026-12-09, batch 9)', async () => {
    const { app, db, start } = demoApp();
    const res = await start();
    const cookie = cookieHeader(cookiesFrom(res));
    const id = collectionOf(res);
    const files = () =>
      (db.$client.prepare('select count(*) as n from attachments where collection_id = ?').get(id) as { n: number }).n;
    const room = DEMO_MAX_FILES - files();
    const send = (i: number) => {
      const form = new FormData();
      form.set('file', new File([new TextEncoder().encode(`name\nCar ${i}\n`)], `cars-${i}.csv`));
      return app.request(`/api/collections/${id}/imports/files`, {
        method: 'POST',
        headers: { ...ORIGIN, cookie },
        body: form,
      });
    };
    const answers = await Promise.all(Array.from({ length: room + 5 }, (_, i) => send(i)));
    expect(answers.filter((r) => r.status === 403)).toHaveLength(5);
    expect(files()).toBe(DEMO_MAX_FILES);
  });

  it('first-run setup works with a visitor cookie, and only with the token (Codex adversarial review of 1fff24c)', async () => {
    const { app, db, start } = demoApp();
    const cookie = cookieHeader(cookiesFrom(await start()));
    const setup = (setupToken?: string) =>
      app.request(
        '/api/setup',
        json(
          {
            ...(setupToken ? { setupToken } : {}),
            method: 'local',
            username: 'operator',
            password: 'a long enough password',
            collectionName: 'Trains',
            baseCurrency: 'USD',
            // The demo keeps its own online settings, whatever is ticked.
            catalogLookup: true,
            wikidataLookup: true,
            updateCheck: true,
          },
          { ...ORIGIN, cookie },
        ),
      );
    expect((await setup()).status).toBe(403);
    expect((await setup('wrong-token')).status).toBe(403);
    // The small body limit holds with a visitor's cookie too (Codex review of 282c193).
    const big = await app.request(
      '/api/setup',
      json({ setupToken: 'x', padding: 'x'.repeat(ANONYMOUS_BODY_BYTES) }, { ...ORIGIN, cookie }),
    );
    expect(big.status).toBe(413);
    expect((await setup(SETUP_TOKEN)).status).toBe(201);
    expect(getInstallSetting(db, 'catalog.lookup')).toBe(false);
    expect(getInstallSetting(db, 'lookup.online')).toBe(false);
    expect(getInstallSetting(db, 'update.check')).toBe(false);
    expect((await setup(SETUP_TOKEN)).status).toBe(409);
  });

  it('a fresh demo server never opens first-run setup without the token', async () => {
    const server = await startServer(
      tempConfig({
        demo: {
          maxSandboxes: 5,
          idleMinutes: 120,
          maxHours: 24,
          perHour: 10,
          pool: 0,
          geoFile: join(tmpdir(), 'no-geo.mmdb'),
        },
      }),
      { log: silentLogger, seed: null },
    );
    cleanups.push(() => server.close());
    const status = await body(fetch(`${server.url}/api/auth/status`));
    expect(status.setupRequired).toBe(true);
    expect(status.setup.windowOpen).toBe(false);
    expect(status.demo.enabled).toBe(true);
  });

  it('never offers a visitor searching or sending to the community catalog, even with the switches on', async () => {
    const { app, db, start } = demoApp();
    setInstallSetting(db, 'catalog.lookup', true);
    setInstallSetting(db, 'catalog.submit', true);
    const res = await start();
    const cookie = cookieHeader(cookiesFrom(res));
    const id = collectionOf(res);
    const settings = await body(app.request(`/api/collections/${id}/settings`, { headers: { cookie } }));
    expect(settings.install).toMatchObject({ catalogLookup: false, catalogSubmit: false });
    const series = await body(
      app.request(`/api/collections/${id}/reference/series`, json({ name: 'Visitor series' }, { ...ORIGIN, cookie })),
    );
    const card = await body(app.request(`/api/collections/${id}/series/${series.id}/catalog`, { headers: { cookie } }));
    expect(card.submitOn).toBe(false);
    // Nor searching it, with lookups on (Codex Y4).
    for (const path of [
      'series-catalog?q=state',
      'catalog/search?q=hopper',
      'catalog/barcode-guess?code=022899136059',
      'catalog/name-check?name=Test',
    ])
      expect((await app.request(`/api/collections/${id}/${path}`, { headers: { cookie } })).status).toBe(403);
    // Nor fetching the prefix rules for a show snapshot (Antigravity review of c1da3fc).
    const snap = await body(app.request(`/api/collections/${id}/show-snapshot`, { headers: { cookie } }));
    expect(snap.barcodePrefixes).toEqual([]);
    expect(getInstallSetting(db, 'catalog.barcode_prefixes')).toBeNull();
  });

  it('is off on a normal install', async () => {
    const { app } = testApp();
    const res = await app.request('/demo/start', { method: 'POST', headers: ORIGIN });
    expect(res.status).toBe(404);
    expect((await body(app.request('/api/auth/status'))).demo).toBeNull();
  });
});

describe('demo allow-list', () => {
  const id = 'c1';
  it('reads freely, writes only to the own collection', () => {
    expect(allowed('GET', `/api/collections/${id}/items`, id)).toBe(true);
    expect(allowed('GET', '/api/admin/accounts', id)).toBe(false);
    expect(allowed('POST', `/api/collections/${id}/items`, id)).toBe(true);
    expect(allowed('POST', `/api/collections/${id}/attachments`, id)).toBe('files');
    expect(allowed('POST', '/api/collections/other/items', id)).toBe(false);
    expect(allowed('POST', `/api/collections/${id}/people`, id)).toBe(false);
    for (const t of ['transfer', 'transfer-check', 'transfer-export', 'transfer-import']) {
      expect([t, allowed('POST', `/api/collections/${id}/items/${t}`, id)]).toEqual([t, false]);
    }
    // Every upload counts against the file limit, not just photos.
    for (const u of [
      'imports/files',
      'jmri/roster/files',
      'jmri/roster/export/files',
      'jmri/ops/files',
      'jmri/ops/export/files',
    ]) {
      expect([u, allowed('POST', `/api/collections/${id}/${u}`, id)]).toEqual([u, 'files']);
    }
    expect(allowed('PATCH', '/api/me/preferences', id)).toBe(true);
    expect(allowed('POST', '/api/auth/logout', id)).toBe(true);
    expect(allowed('GET', '/mcp', id)).toBe(false);
    expect(allowed('GET', '/', id)).toBe(true);
  });
});

describe('the per-address counter (Antigravity review R8)', () => {
  it('forgets an address an hour after its last visit, even if it never comes back', () => {
    const counter = new HourlyCounter(10);
    const t0 = 1_800_000_000_000;
    counter.allow('203.0.113.7', t0);
    counter.allow('198.51.100.2', t0 + 30 * 60 * 1000);
    counter.prune(t0 + 59 * 60 * 1000);
    expect(counter.size).toBe(2);
    counter.prune(t0 + 61 * 60 * 1000);
    expect(counter.size).toBe(1);
  });
});
