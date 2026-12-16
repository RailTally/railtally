import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createCatalogApp } from '../src/app.ts';
import { createStaff, resetStaffPassword, SignInLimiter } from '../src/auth.ts';
import { BUNDLED_SEED_DIR, loadCatalogConfig } from '../src/config.ts';
import { openCatalog } from '../src/db.ts';
import { writeExport } from '../src/export.ts';
import { getProduct, searchProducts } from '../src/products.ts';
import { proxyMatcher, visitorAddress } from '../src/proxies.ts';
import { loadReferences } from '../src/references.ts';

const refs = loadReferences(BUNDLED_SEED_DIR);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const CSV = [
  'category,catalog_number,name,scale,road_name,road_number,car_type,msrp',
  'rolling_stock,50005840,Cylindrical covered hopper,N,CN,378211,Cylindrical covered hopper,27.95',
  'rolling_stock,50005841,Cylindrical covered hopper,N,CN,378219,Cylindrical covered hopper,27.95',
  'rolling_stock,50005899,Mystery car,N,Not A Railroad,1,,',
].join('\n');

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'rt-catalog-admin-'));
  dirs.push(dataDir);
  const db = openCatalog(':memory:');
  const password = await createStaff(db, { username: 'Maint', displayName: 'Maintainer' });
  const app = createCatalogApp({
    db: () => db,
    admin: { refs, dataDir, backupsDir: join(dataDir, 'backups') },
    exportsDir: join(dataDir, 'exports'),
    publicUrl: 'http://catalog.test',
    ratePerMinute: 1000,
    clientAddress: (req) => req.headers.get('x-test-peer') ?? 'peer',
  });
  return { db, app, password, dataDir };
}

type App = Awaited<ReturnType<typeof setup>>['app'];

async function signIn(app: App, password: string, peer = 'peer') {
  const res = await app.request('/admin/login', {
    method: 'POST',
    headers: { 'x-test-peer': peer },
    body: new URLSearchParams({ username: 'maint', password }),
  });
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return { res, cookie };
}

const csrfOf = (html: string) => /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';

async function pageWithCsrf(app: App, cookie: string, path = '/admin') {
  const html = await (await app.request(path, { headers: { cookie } })).text();
  return { html, csrf: csrfOf(html) };
}

const post = (app: App, cookie: string, path: string, fields: Record<string, string>) =>
  app.request(path, { method: 'POST', headers: { cookie }, body: new URLSearchParams(fields) });

describe('catalog admin interface', () => {
  it('needs a signed-in staff member, and a CSRF token on every form', async () => {
    const { app, password } = await setup();
    const anonymous = await app.request('/admin');
    expect(anonymous.status).toBe(303);
    expect(anonymous.headers.get('location')).toBe('/admin/login');

    expect((await signIn(app, 'wrong password')).res.status).toBe(401);
    // A huge sign-in form is refused before it's read (L2 review A5).
    expect((await signIn(app, 'x'.repeat(100_000))).res.status).toBe(413);
    const { res, cookie } = await signIn(app, password);
    expect(res.status).toBe(303);
    expect(res.headers.get('set-cookie')).toMatch(/HttpOnly/i);
    expect(res.headers.get('set-cookie')).toMatch(/SameSite=Strict/i);

    const { html, csrf } = await pageWithCsrf(app, cookie);
    expect(html).toContain('Community catalog');
    expect(csrf).not.toBe('');
    expect((await post(app, cookie, '/admin/export', {})).status).toBe(403);
    expect((await post(app, cookie, '/admin/export', { csrf: 'nope' })).status).toBe(403);
    expect((await post(app, cookie, '/admin/export', { csrf })).status).toBe(303);

    await post(app, cookie, '/admin/logout', { csrf });
    expect((await app.request('/admin', { headers: { cookie } })).status).toBe(303);
  });

  it('upload: dry run first, then Publish writes the good rows', async () => {
    const { app, db, password } = await setup();
    const { cookie } = await signIn(app, password);
    const { csrf } = await pageWithCsrf(app, cookie, '/admin/upload');
    const form = new FormData();
    form.set('csrf', csrf);
    form.set('file', new File([CSV], 'atlas.csv', { type: 'text/csv' }));
    form.set('maker', 'mfr:atlas');
    form.set('licence', 'CC-BY-4.0');
    form.set('credit', 'Product data from Atlas, CC BY 4.0');
    form.set('permission', 'Test: emailed permission');
    const dry = await app.request('/admin/upload', { method: 'POST', headers: { cookie }, body: form });
    const html = await dry.text();
    expect(dry.status).toBe(200);
    expect(html).toContain('<strong>2</strong> new');
    expect(html).toContain('Not A Railroad');
    expect(searchProducts(db, { catalog: '50005840' })).toHaveLength(0); // nothing written yet

    const action = /action="(\/admin\/upload\/[^"]+\/publish)"/.exec(html)?.[1] ?? '';
    const published = await post(app, cookie, action, { csrf });
    expect(published.status).toBe(303);
    expect(published.headers.get('location')).toBe('/admin/uploads?msg=published');
    expect(searchProducts(db, { catalog: '50005840' })[0]).toMatchObject({
      licence: 'CC-BY-4.0',
      source: 'manufacturer',
    });
    // The pending file is gone: publishing twice doesn't work.
    expect((await post(app, cookie, action, { csrf })).status).toBe(410);
    const history = await (await app.request('/admin/uploads', { headers: { cookie } })).text();
    expect(history).toContain('Test: emailed permission');
  });

  it('upload: a list we put together publishes as community, CC0 (the maintainer 2026-12-14)', async () => {
    const { app, db, password } = await setup();
    const { cookie } = await signIn(app, password);
    const page = await (await app.request('/admin/upload', { headers: { cookie } })).text();
    expect(page).toContain('name="source" value="community"');
    expect(page).toContain('name="relabel" value="yes"');
    const { csrf } = await pageWithCsrf(app, cookie, '/admin/upload');
    const form = new FormData();
    form.set('csrf', csrf);
    form.set('file', new File([CSV], 'atlas.csv', { type: 'text/csv' }));
    form.set('maker', 'mfr:atlas');
    form.set('source', 'community');
    form.set('licence', 'CC-BY-4.0');
    form.set('credit', 'RailTally');
    form.set('permission', 'Compiled from our own boxes');
    const html = await (await app.request('/admin/upload', { method: 'POST', headers: { cookie }, body: form })).text();
    expect(html).toContain('Community list · CC0-1.0 · RailTally');
    const action = /action="(\/admin\/upload\/[^"]+\/publish)"/.exec(html)?.[1] ?? '';
    expect((await post(app, cookie, action, { csrf })).status).toBe(303);
    expect(searchProducts(db, { catalog: '50005840' })[0]).toMatchObject({
      licence: 'CC0-1.0',
      source: 'community',
      credit: 'RailTally',
    });

    form.set('source', 'somebody');
    form.set('csrf', (await pageWithCsrf(app, cookie, '/admin/upload')).csrf);
    const bad = await app.request('/admin/upload', { method: 'POST', headers: { cookie }, body: form });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain('Pick whose list it is.');
  });

  it('a file that fails the re-check on Publish says why, and is cleared (L2 review F2)', async () => {
    const { app, password, dataDir } = await setup();
    const { cookie } = await signIn(app, password);
    const { csrf } = await pageWithCsrf(app, cookie, '/admin/upload');
    const form = new FormData();
    form.set('csrf', csrf);
    form.set('file', new File([CSV], 'atlas.csv', { type: 'text/csv' }));
    form.set('maker', 'mfr:atlas');
    form.set('licence', 'CC0-1.0');
    form.set('credit', '');
    form.set('permission', 'Test');
    const html = await (await app.request('/admin/upload', { method: 'POST', headers: { cookie }, body: form })).text();
    const action = /action="(\/admin\/upload\/([^"]+)\/publish)"/.exec(html);
    // The pending file is damaged before Publish.
    writeFileSync(join(dataDir, 'pending', `${action?.[2]}.bin`), new Uint8Array([0x50, 0x4b, 0, 0]));
    const published = await post(app, cookie, action?.[1] ?? '', { csrf });
    expect(published.status).toBe(400);
    expect(readdirSync(join(dataDir, 'pending'))).toEqual([]);
  });

  it('refuses an upload without a manufacturer, licence or permission', async () => {
    const { app, password } = await setup();
    const { cookie } = await signIn(app, password);
    const { csrf } = await pageWithCsrf(app, cookie, '/admin/upload');
    const form = new FormData();
    form.set('csrf', csrf);
    form.set('file', new File([CSV], 'atlas.csv'));
    form.set('licence', 'CC0-1.0');
    form.set('permission', 'x');
    const res = await app.request('/admin/upload', { method: 'POST', headers: { cookie }, body: form });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Pick the manufacturer.');
  });

  it('edits a product (new revision, logged) and withdraws a duplicate', async () => {
    const { app, db, password, dataDir } = await setup();
    const { cookie } = await signIn(app, password);
    const { csrf } = await pageWithCsrf(app, cookie, '/admin/upload');
    const form = new FormData();
    form.set('csrf', csrf);
    form.set('file', new File([CSV], 'atlas.csv'));
    form.set('maker', 'mfr:atlas');
    form.set('licence', 'CC0-1.0');
    form.set('permission', 'Test');
    const dry = await (await app.request('/admin/upload', { method: 'POST', headers: { cookie }, body: form })).text();
    await post(app, cookie, /action="(\/admin\/upload\/[^"]+\/publish)"/.exec(dry)?.[1] ?? '', { csrf });
    const [a] = searchProducts(db, { catalog: '50005840' });
    const [b] = searchProducts(db, { catalog: '50005841' });

    const edit = {
      csrf,
      category: 'rolling_stock',
      catalogNumber: '50005840',
      name: 'Cylindrical covered hopper (corrected)',
      scale: 'N',
      roadName: 'CN',
      roadNumber: '378211',
      reportingMark: '',
      paintScheme: 'Noodle',
      carType: 'Cylindrical covered hopper',
      prototypeModel: '',
      productLine: '',
      trackSystem: '',
      piecesPerPack: '1',
    };
    expect((await post(app, cookie, `/admin/products/${a?.id}`, edit)).status).toBe(303);
    expect(getProduct(db, a?.id ?? '')).toMatchObject({
      name: 'Cylindrical covered hopper (corrected)',
      paintScheme: 'Noodle',
      revision: 2,
    });
    const detail = await (await app.request(`/admin/products/${a?.id}`, { headers: { cookie } })).text();
    expect(detail).toContain('edit');
    expect(detail).toContain('maint');

    // Same catalog and road number as another product: refused.
    const clash = await post(app, cookie, `/admin/products/${a?.id}`, {
      ...edit,
      catalogNumber: '50005841',
      roadNumber: '378219',
    });
    expect(clash.status).toBe(400);
    expect(await clash.text()).toContain('Another product already has this catalog and road number');

    // Longer than RailTally accepts: refused, and the form says how long a field may be (K8).
    expect(detail).toContain('name="roadNumber" value="378211" maxlength="40"');
    const tooLong = await post(app, cookie, `/admin/products/${a?.id}`, { ...edit, roadNumber: '9'.repeat(41) });
    expect(tooLong.status).toBe(400);
    expect(await tooLong.text()).toContain('The road number is too long');

    expect(
      (
        await post(app, cookie, `/admin/products/${b?.id}/withdraw`, {
          csrf,
          replacedBy: a?.id ?? '',
          reason: 'duplicate',
        })
      ).status,
    ).toBe(303);
    expect(getProduct(db, b?.id ?? '')?.id).toBe(a?.id); // follows the replacement
    expect(searchProducts(db, { catalog: '50005841' })).toHaveLength(0);
    // The served export is rewritten at once, without the withdrawn product (Codex review of 1690fc6).
    const manifest = await app.request('/exports/v1/manifest.json');
    expect(manifest.headers.get('cache-control')).toBe('no-cache');
    const all = gunzipSync(readFileSync(join(dataDir, 'exports', 'v1', 'cc0', 'all.jsonl.gz'))).toString();
    expect(all).toContain('378211');
    expect(all).not.toContain('378219');
  });

  it('links a piece sold only in a set from the Products table, though it has no number (Q2)', async () => {
    const { app, db, password } = await setup();
    const { cookie } = await signIn(app, password);
    const { csrf } = await pageWithCsrf(app, cookie, '/admin/upload');
    const form = new FormData();
    form.set('csrf', csrf);
    form.set('file', new File([CSV], 'atlas.csv'));
    form.set('maker', 'mfr:atlas');
    form.set('licence', 'CC0-1.0');
    form.set('permission', 'Test');
    const dry = await (await app.request('/admin/upload', { method: 'POST', headers: { cookie }, body: form })).text();
    await post(app, cookie, /action="(\/admin\/upload\/[^"]+\/publish)"/.exec(dry)?.[1] ?? '', { csrf });
    const [a] = searchProducts(db, { catalog: '50005840' });
    db.prepare("UPDATE products SET catalog_number = '', catalog_number_norm = '', in_set_only = 1 WHERE id = ?").run(
      a?.id,
    );
    const list = await (await app.request('/admin/products', { headers: { cookie } })).text();
    expect(list).toContain(`<a href="/admin/products/${a?.id}"><span class="muted">only in a set</span></a>`);
  });

  it('changes a password (signing out other sessions), and the command line resets one', async () => {
    const { app, db, password } = await setup();
    const one = await signIn(app, password);
    const two = await signIn(app, password);
    const { csrf } = await pageWithCsrf(app, one.cookie, '/admin/password');
    const wrong = await post(app, one.cookie, '/admin/password', {
      csrf,
      current: 'nope',
      next: 'a much longer password',
      confirm: 'a much longer password',
    });
    expect(wrong.status).toBe(400);
    const ok = await post(app, one.cookie, '/admin/password', {
      csrf,
      current: password,
      next: 'a much longer password',
      confirm: 'a much longer password',
    });
    expect(ok.status).toBe(303);
    expect((await app.request('/admin', { headers: { cookie: one.cookie } })).status).toBe(200);
    expect((await app.request('/admin', { headers: { cookie: two.cookie } })).status).toBe(303); // signed out
    expect((await signIn(app, 'a much longer password')).res.status).toBe(303);

    const fresh = await resetStaffPassword(db, 'MAINT');
    expect((await signIn(app, fresh)).res.status).toBe(303);
    expect((await app.request('/admin', { headers: { cookie: one.cookie } })).status).toBe(303);
  });

  it('slows down repeated wrong passwords from one address', async () => {
    const { app, password } = await setup();
    for (let i = 0; i < 10; i++) expect((await signIn(app, 'wrong', 'attacker')).res.status).toBe(401);
    expect((await signIn(app, password, 'attacker')).res.status).toBe(429);
    expect((await signIn(app, password, 'someone-else')).res.status).toBe(303);
  });

  it('escapes everything it shows', async () => {
    const { app, db, password } = await setup();
    const { cookie } = await signIn(app, password);
    const { csrf } = await pageWithCsrf(app, cookie, '/admin/upload');
    const form = new FormData();
    form.set('csrf', csrf);
    form.set('file', new File(['category,catalog_number,name\nrolling_stock,1,<script>alert(1)</script>'], 'x.csv'));
    form.set('maker', 'mfr:atlas');
    form.set('licence', 'CC0-1.0');
    form.set('permission', '<b>bold</b>');
    const html = await (await app.request('/admin/upload', { method: 'POST', headers: { cookie }, body: form })).text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
    expect(db.prepare('SELECT count(*) AS n FROM products').get()).toEqual({ n: 0 });
  });
});

describe('roles (Codex review #42)', () => {
  it('lets a moderator edit but not upload, export, back up or withdraw', async () => {
    const { db, app } = await setup();
    const modPassword = await createStaff(db, { username: 'mod', displayName: 'Mod', role: 'moderator' });
    const res = await app.request('/admin/login', {
      method: 'POST',
      headers: { 'x-test-peer': 'mod' },
      body: new URLSearchParams({ username: 'mod', password: modPassword }),
    });
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const { html, csrf } = await pageWithCsrf(app, cookie);
    expect(html).not.toContain('href="/admin/upload"');
    expect((await app.request('/admin/products', { headers: { cookie } })).status).toBe(200);
    for (const path of ['/admin/upload', '/admin/uploads'])
      expect((await app.request(path, { headers: { cookie } })).status).toBe(403);
    for (const path of [
      '/admin/export',
      '/admin/backup',
      '/admin/products/x/withdraw',
      '/admin/products/a%2Fb/withdraw',
      '/admin/upload/x/publish',
      '/admin/prefixes',
      '/admin/prefixes/x/delete',
    ])
      expect((await post(app, cookie, path, { csrf })).status).toBe(403);
    expect((await app.request('/admin/prefixes', { headers: { cookie } })).status).toBe(403);
  });
});

describe('barcode prefixes (the maintainer, 2026-12-16)', () => {
  it('starts with the checked prefixes and serves them to installs with an ETag', async () => {
    const { app } = await setup();
    const res = await app.request('/api/v1/barcode-prefixes');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { prefixes: { prefix: string; manufacturerKey: string }[] };
    expect(body.prefixes.map((p) => p.prefix)).toEqual(['0022899', '0695140', '0724771', '0797534', '4949727']);
    // Rules only: no proving codes, notes or staff names go out.
    expect(JSON.stringify(body)).not.toContain('checkedWith');
    expect(JSON.stringify(body)).not.toContain('maintainer');
    const etag = res.headers.get('etag') ?? '';
    expect(etag).not.toBe('');
    const again = await app.request('/api/v1/barcode-prefixes', { headers: { 'if-none-match': etag } });
    expect(again.status).toBe(304);
  });

  it('puts the rules in the nightly export', async () => {
    const { db, dataDir } = await setup();
    const manifest = writeExport(db, join(dataDir, 'exports'));
    expect(manifest.barcodePrefixes.rules).toBe(5);
    const file = JSON.parse(readFileSync(join(dataDir, 'exports', 'v1', 'barcode-prefixes.json'), 'utf8')) as {
      prefixes: unknown[];
    };
    expect(file.prefixes).toHaveLength(5);
  });

  it('adds, changes and deletes a prefix only with a barcode that proves it', async () => {
    const { app, password } = await setup();
    const { cookie } = await signIn(app, password);
    const { html, csrf } = await pageWithCsrf(app, cookie, '/admin/prefixes');
    expect(html).toContain('0022899');
    const fields = {
      csrf,
      prefix: '0',
      length: '10',
      manufacturerKey: 'mfr:micro-trains',
      scaleKeys: 'scale:n',
      numberStart: '0',
      numberLength: '8',
      numberFormat: '### ## ###',
      checkedWith: '0210038801',
      note: 'box on the shelf',
    };
    // The proving code's number is fine, but a typo in the format is refused with a reason.
    const bad = await post(app, cookie, '/admin/prefixes', { ...fields, numberFormat: '###' });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain('one # for each digit');
    const notProved = await post(app, cookie, '/admin/prefixes', {
      ...fields,
      length: '13',
      checkedWith: '022899136058',
    });
    expect(notProved.status).toBe(400);
    expect((await post(app, cookie, '/admin/prefixes', fields)).status).toBe(303);
    const list = (await (await app.request('/api/v1/barcode-prefixes')).json()) as {
      prefixes: { prefix: string; length: number; numberFormat: string | null }[];
    };
    expect(list.prefixes.find((p) => p.length === 10)).toMatchObject({ prefix: '0', numberFormat: '### ## ###' });
    // The same prefix and length twice is refused.
    expect((await post(app, cookie, '/admin/prefixes', fields)).status).toBe(400);

    const page = await (await app.request('/admin/prefixes', { headers: { cookie } })).text();
    const id = /href="\/admin\/prefixes\/([0-9a-f-]+)">Edit<\/a><\/td><\/tr>/.exec(
      page.split('0210038801')[1] ?? '',
    )?.[1];
    expect(id).toBeTruthy();
    expect((await post(app, cookie, `/admin/prefixes/${id}`, { ...fields, note: 'changed' })).status).toBe(303);
    expect(await (await app.request('/admin/prefixes', { headers: { cookie } })).text()).toContain('changed');
    expect((await post(app, cookie, `/admin/prefixes/${id}/delete`, { csrf })).status).toBe(303);
    const after = (await (await app.request('/api/v1/barcode-prefixes')).json()) as { prefixes: unknown[] };
    expect(after.prefixes).toHaveLength(5);
  });
});

describe('sign-in limits (Codex review #21)', () => {
  it('counts attempts still being checked, and checks only a few at once', () => {
    const l = new SignInLimiter(3, 2);
    l.start('a');
    l.start('a');
    expect(l.busy).toBe(true); // two running from anywhere: the rest wait
    l.fail('a');
    expect(l.blocked('a')).toBe(true); // one failure + two still running = the limit
    expect(l.blocked('b')).toBe(false);
    l.finish('a');
    l.finish('a');
    expect(l.busy).toBe(false);
    expect(l.blocked('a')).toBe(false);
  });

  it('refuses attempts sent together once they reach the limit', async () => {
    const { app } = await setup();
    const tries: number[] = [];
    for (let round = 0; round < 8; round++)
      tries.push(
        ...(await Promise.all(
          Array.from({ length: 30 }, () => signIn(app, 'wrong password', 'flood').then((r) => r.res.status)),
        )),
      );
    // Never more than 10 wrong-password answers, however many arrive at once.
    expect(tries.filter((s) => s === 401).length).toBeLessThanOrEqual(10);
    expect(tries.every((s) => s === 401 || s === 429 || s === 503)).toBe(true);
    expect((await signIn(app, 'wrong password', 'flood')).res.status).toBe(429);
  });

  it('takes no slot while a form is still arriving (Codex review of 1690fc6)', async () => {
    const { app, password } = await setup();
    // Five sign-ins whose bodies never finish arriving.
    const stalled = Array.from({ length: 5 }, () =>
      app.request('/admin/login', {
        method: 'POST',
        headers: { 'x-test-peer': 'slow', 'content-type': 'application/x-www-form-urlencoded' },
        body: new ReadableStream({ start() {} }),
        duplex: 'half',
      } as RequestInit),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect((await signIn(app, password, 'staff')).res.status).toBe(303);
    void stalled;
  });
});

describe('trusted proxies (Codex review #23)', () => {
  it('takes the visitor address only from a listed proxy', () => {
    const trusts = proxyMatcher(['172.31.250.2']);
    expect(visitorAddress('172.31.250.2', '203.0.113.9', trusts)).toBe('203.0.113.9');
    expect(visitorAddress('::ffff:172.31.250.2', '1.1.1.1, 203.0.113.9', trusts)).toBe('203.0.113.9');
    // The demo container on the same network can't speak for visitors.
    expect(visitorAddress('172.31.250.3', '203.0.113.9', trusts)).toBe('172.31.250.3');
    expect(visitorAddress('172.31.250.2', 'not-an-ip', trusts)).toBe('172.31.250.2');
    expect(visitorAddress(undefined, null, trusts)).toBe('unknown');
    // Two proxies in a row: read from the right past our own (Antigravity review of 1690fc6).
    const chain = proxyMatcher(['10.0.0.1', '10.0.0.2']);
    expect(visitorAddress('10.0.0.2', '203.0.113.9, 10.0.0.1', chain)).toBe('203.0.113.9');
    expect(visitorAddress('10.0.0.2', '6.6.6.6, 203.0.113.9, 10.0.0.1', chain)).toBe('203.0.113.9');
    expect(proxyMatcher(['10.0.0.0/8'])('10.1.2.3')).toBe(true);
    expect(() => proxyMatcher(['10.0.0.0/33'])).toThrow();
    expect(() => proxyMatcher(['caddy'])).toThrow();
    // A stray slash or blank prefix must not become /0 (Codex review of 1690fc6).
    expect(() => proxyMatcher(['172.31.250.2/'])).toThrow();
    expect(() => proxyMatcher(['172.31.250.2/ '])).toThrow();
    expect(() => proxyMatcher(['172.31.250.2/-1'])).toThrow();
  });

  it('refuses the old trust-everyone setting on its own', () => {
    expect(() => loadCatalogConfig({ CATALOG_TRUST_PROXY: 'true' })).toThrow(/CATALOG_TRUSTED_PROXIES/);
    expect(loadCatalogConfig({ CATALOG_TRUSTED_PROXIES: '172.31.250.2, 10.0.0.0/8' }).trustedProxies).toEqual([
      '172.31.250.2',
      '10.0.0.0/8',
    ]);
    expect(() => loadCatalogConfig({ CATALOG_TRUSTED_PROXIES: 'nope' })).toThrow();
    expect(loadCatalogConfig({}).trustedProxies).toEqual([]);
  });
});
