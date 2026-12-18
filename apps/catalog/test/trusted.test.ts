// Trusted keys (docs/community-catalog.md §6.4; the maintainer, 2026-12-18): what a trusted key
// sends is approved as it arrives, except what a check flags; blocking takes trust away; only the
// maintainer can trust a key.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCatalogApp } from '../src/app.ts';
import { createStaff } from '../src/auth.ts';
import { BUNDLED_SEED_DIR } from '../src/config.ts';
import { type CatalogDb, openCatalog } from '../src/db.ts';
import { getPublicProduct } from '../src/products.ts';
import { loadReferences } from '../src/references.ts';
import { listSenders, pendingCount, senderOf, setKeyBlocked, setKeyTrusted } from '../src/review.ts';
import { approveSeries, getPublicSeries, seriesSubmissionStatus, submitSeries } from '../src/series.ts';
import { authenticateKey, createSubmitterKey, submissionStatus, submitBatch } from '../src/submissions.ts';
import { approveTrustedSend, approveTrustedSeries } from '../src/trusted.ts';
import { applyUpload, planUpload } from '../src/upload.ts';

const refs = loadReferences(BUNDLED_SEED_DIR);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const csv = (rows: string[][]) => new TextEncoder().encode(rows.map((r) => r.join(',')).join('\n'));
// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON answers
const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

/** A catalog with one Atlas hopper and one Micro-Trains boxcar, and a submit key. */
function catalog() {
  const db = openCatalog(':memory:');
  const head = ['category', 'catalog_number', 'name', 'scale', 'road_name', 'road_number'];
  const upload = (maker: string, row: string[]) =>
    applyUpload(
      db,
      refs,
      planUpload(db, refs, csv([head, row]), {
        manufacturerKey: maker,
        licence: 'CC-BY-4.0',
        credit: 'Data from the maker',
        permission: 'Test',
        uploadedBy: 'tester',
        fileName: 'test.csv',
      }),
    );
  upload('mfr:atlas', ['rolling_stock', '50005840', 'Covered hopper', 'N', 'CN', '378211']);
  upload('mfr:micro-trains', ['rolling_stock', '101 00 010', "40' boxcar Delaware", 'N', '', '']);
  const id = (n: string) =>
    (db.prepare('SELECT id FROM products WHERE catalog_number = ?').get(n) as { id: string }).id;
  const made = createSubmitterKey(db, { displayName: 'Tester', agreeCc0: true });
  if (!made.ok) throw new Error(made.message);
  const key = authenticateKey(db, `Bearer ${made.key}`);
  if (!key) throw new Error('no key');
  return { db, key: key.id, secret: made.key, hopper: id('50005840'), boxcar: id('101 00 010') };
}

let sends = 0;
const sid = () => `trusted-${String(++sends).padStart(6, '0')}`;
const send = (db: CatalogDb, keyId: string, items: unknown[]) => {
  const r = submitBatch(db, refs, keyId, { sendId: sid(), items });
  if (!r.ok) throw new Error(JSON.stringify(r.problems));
  return r;
};
const facts = (extra: Record<string, unknown> = {}) => ({
  category: 'rolling_stock',
  manufacturerKey: 'mfr:atlas',
  catalogNumber: '50009999',
  name: 'Covered hopper',
  scaleKey: 'scale:n',
  roadNameKey: 'road:cn',
  roadNumber: '1001',
  ...extra,
});
const statusOf = (db: CatalogDb, key: string, r: ReturnType<typeof send>, ref: string) => {
  if (!r.ok) throw new Error('refused');
  const id = (r.items.find((i) => i.ref === ref) as { id: string }).id;
  return submissionStatus(db, key, [id])[0];
};

describe('trusting a key', () => {
  it('is recorded and audited; a blocked key can’t be trusted, and blocking takes trust away', () => {
    const { db, key } = catalog();
    expect(senderOf(db, key).trusted).toBe(false);
    expect(setKeyTrusted(db, key, true, 'maint')).toBe('ok');
    expect(senderOf(db, key).trusted).toBe(true);
    expect(listSenders(db, { trusted: true }).rows.map((r) => r.id)).toEqual([key]);
    expect(setKeyTrusted(db, 'nobody', true, 'maint')).toBe('missing');
    setKeyBlocked(db, key, true, 'Spam', 'maint');
    expect(senderOf(db, key)).toMatchObject({ blocked: true, trusted: false });
    expect(setKeyTrusted(db, key, true, 'maint')).toBe('blocked');
    // Unblocking doesn't give the trust back.
    setKeyBlocked(db, key, false, '', 'maint');
    expect(senderOf(db, key)).toMatchObject({ blocked: false, trusted: false });
    const actions = (
      db.prepare("SELECT action FROM audit_log WHERE target_type = 'submitter_keys'").all() as {
        action: string;
      }[]
    ).map((a) => a.action);
    expect(actions).toEqual(['submitter_key.trust', 'submitter_key.block', 'submitter_key.unblock']);
  });
});

describe('what a trusted key sends', () => {
  it('waits for review when the key isn’t trusted', () => {
    const { db, key } = catalog();
    const r = send(db, key, [{ kind: 'create', ref: 'a', facts: facts() }]);
    expect(approveTrustedSend(db, refs, key, r.ok ? r.batchId : '')).toEqual({ approved: 0, waiting: 1 });
    expect(statusOf(db, key, r, 'a')?.status).toBe('pending');
  });

  it('publishes new products and corrections as they arrive, credited to the key', () => {
    const { db, key, hopper } = catalog();
    setKeyTrusted(db, key, true, 'maint');
    const r = send(db, key, [
      { kind: 'create', ref: 'a', facts: facts() },
      { kind: 'update', ref: 'c', productId: hopper, baseRevision: 1, changes: { roadNumber: '378212' } },
    ]);
    expect(approveTrustedSend(db, refs, key, r.ok ? r.batchId : '')).toEqual({ approved: 2, waiting: 0 });
    const made = statusOf(db, key, r, 'a');
    expect(made?.status).toBe('approved');
    expect(getPublicProduct(db, made?.publishedId as string)).toMatchObject({
      source: 'community',
      licence: 'CC0-1.0',
    });
    expect(getPublicProduct(db, hopper)).toMatchObject({ roadNumber: '378212', licence: 'CC-BY-4.0' });
    expect(pendingCount(db).pending).toBe(0);
    expect(senderOf(db, key).approved).toBe(2);
    const row = db.prepare('SELECT reviewed_by FROM submissions WHERE kind = ?').get('create') as {
      reviewed_by: string | null;
    };
    expect(row.reviewed_by).toBeNull();
    const actors = db.prepare("SELECT DISTINCT actor FROM audit_log WHERE action LIKE 'review.%'").all() as {
      actor: string;
    }[];
    expect(actors.map((a) => a.actor)).toEqual([`trusted key ${senderOf(db, key).reference}`]);
  });

  it('leaves flagged groups waiting and approves the rest', () => {
    const { db, key, hopper } = catalog();
    setKeyTrusted(db, key, true, 'maint');
    const r = send(db, key, [
      { kind: 'create', ref: 'fine', facts: facts() },
      // Probably the one the catalog has: punctuation aside, the same number.
      { kind: 'create', ref: 'dupe', facts: facts({ catalogNumber: '5000-5840', roadNumber: '999' }) },
      // A list entry the catalog doesn't know.
      {
        kind: 'create',
        ref: 'unlisted',
        facts: facts({ catalogNumber: '50008888' }),
        unlisted: [{ field: 'carTypeKey', text: 'Funny hopper' }],
      },
      // A correction to a product that changes (below) before it's decided.
      { kind: 'update', ref: 'old', productId: hopper, baseRevision: 1, changes: { name: 'Hopper' } },
    ]);
    db.prepare('UPDATE products SET revision = 2 WHERE id = ?').run(hopper);
    expect(approveTrustedSend(db, refs, key, r.ok ? r.batchId : '')).toEqual({ approved: 1, waiting: 3 });
    expect(statusOf(db, key, r, 'fine')?.status).toBe('approved');
    for (const ref of ['dupe', 'unlisted', 'old']) expect(statusOf(db, key, r, ref)?.status).toBe('pending');
  });

  it('checks each group against what the same send just published (Codex adversarial review of 578988d)', () => {
    const { db, key } = catalog();
    setKeyTrusted(db, key, true, 'maint');
    const r = send(db, key, [
      { kind: 'create', ref: 'first', facts: facts({ catalogNumber: '50007777' }) },
      // The same number but for a leading zero: probably the one just published.
      { kind: 'create', ref: 'zeros', facts: facts({ catalogNumber: '050007777', roadNumber: '2002' }) },
      // A shared barcode.
      {
        kind: 'create',
        ref: 'barcode',
        facts: facts({ catalogNumber: '50006666', identifiers: [{ kind: 'upc', value: '012345678905' }] }),
      },
      {
        kind: 'create',
        ref: 'barcode2',
        facts: facts({ catalogNumber: '50005555', identifiers: [{ kind: 'upc', value: '012345678905' }] }),
      },
    ]);
    expect(approveTrustedSend(db, refs, key, r.ok ? r.batchId : '')).toEqual({ approved: 2, waiting: 2 });
    for (const ref of ['first', 'barcode']) expect(statusOf(db, key, r, ref)?.status).toBe('approved');
    for (const ref of ['zeros', 'barcode2']) expect(statusOf(db, key, r, ref)?.status).toBe('pending');
    // The reviewer sees what it probably duplicates.
    const flaggedRows = db
      .prepare("SELECT duplicate_of FROM submissions WHERE status = 'pending' AND duplicate_of IS NOT NULL")
      .all();
    expect(flaggedRows).toHaveLength(2);
  });

  it('leaves what approval would refuse waiting, with nothing published', () => {
    const { db, key } = catalog();
    setKeyTrusted(db, key, true, 'maint');
    const r = send(db, key, [{ kind: 'create', ref: 'a', facts: facts() }]);
    // The maker's own list brings the same product before it's decided: its number is taken.
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          ['category', 'catalog_number', 'name', 'scale', 'road_name', 'road_number'],
          ['rolling_stock', '50009999', 'Covered hopper', 'N', 'CN', '1001'],
        ]),
        {
          manufacturerKey: 'mfr:atlas',
          licence: 'CC-BY-4.0',
          credit: 'Data from the maker',
          permission: 'Test',
          uploadedBy: 'tester',
          fileName: 'test.csv',
        },
      ),
    );
    const before = (db.prepare('SELECT count(*) AS n FROM products').get() as { n: number }).n;
    expect(approveTrustedSend(db, refs, key, r.ok ? r.batchId : '')).toEqual({ approved: 0, waiting: 1 });
    expect(statusOf(db, key, r, 'a')?.status).toBe('pending');
    expect((db.prepare('SELECT count(*) AS n FROM products').get() as { n: number }).n).toBe(before);
  });

  it('publishes a series as it arrives, but not one probably already in the catalog', () => {
    const { db, key, boxcar } = catalog();
    setKeyTrusted(db, key, true, 'maint');
    const series = (name: string) =>
      submitSeries(db, refs, key, {
        kind: 'create',
        sendId: sid(),
        manufacturerKey: 'mfr:micro-trains',
        name,
        entries: [{ number: '1', label: 'Delaware', productIds: [boxcar] }],
      });
    const first = series('State Cars');
    if (!first.ok) throw new Error('refused');
    expect(approveTrustedSeries(db, key, first.id)).toBe(true);
    const [done] = seriesSubmissionStatus(db, key, [first.id]);
    expect(done?.status).toBe('approved');
    expect(getPublicSeries(db, done?.publishedId as string)).toMatchObject({ name: 'State Cars' });
    const again = series('State cars ');
    if (!again.ok) throw new Error('refused');
    expect(again.duplicateOf).not.toBeNull();
    expect(approveTrustedSeries(db, key, again.id)).toBe(false);
    expect(seriesSubmissionStatus(db, key, [again.id])[0]?.status).toBe('pending');
    // The reviewer can still decide it as usual.
    expect(approveSeries(db, again.id, { id: null, username: 'maint' }, { name: 'State Cars 2' }, '').ok).toBe(true);
  });
});

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'rt-catalog-trusted-'));
  dirs.push(dataDir);
  const c = catalog();
  const password = await createStaff(c.db, { username: 'Maint', displayName: 'Maintainer' });
  const modPassword = await createStaff(c.db, { username: 'Mod', role: 'moderator' });
  const app = createCatalogApp({
    db: () => c.db,
    refs,
    admin: { refs, dataDir, backupsDir: join(dataDir, 'backups') },
    exportsDir: join(dataDir, 'exports'),
    publicUrl: 'http://catalog.test',
    ratePerMinute: 1000,
    clientAddress: () => 'peer',
  });
  const signIn = async (username: string, pass: string) => {
    const res = await app.request('/admin/login', {
      method: 'POST',
      body: new URLSearchParams({ username, password: pass }),
    });
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  return { ...c, app, maint: await signIn('maint', password), mod: await signIn('mod', modPassword) };
}
const csrfOf = (html: string) => /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';

describe('the Senders page and the send endpoints', () => {
  it('lets only the maintainer trust a key, then sends from it are published on arrival', async () => {
    const { db, app, key, secret, boxcar, maint, mod } = await setup();
    const modPage = await (await app.request('/admin', { headers: { cookie: mod } })).text();
    const denied = await app.request(`/admin/senders/${key}/trust`, {
      method: 'POST',
      headers: { cookie: mod },
      body: new URLSearchParams({ csrf: csrfOf(modPage), trusted: 'on' }),
    });
    expect(denied.status).toBe(403);
    const page = await (await app.request('/admin/senders?show=all', { headers: { cookie: maint } })).text();
    expect(page).toContain('Trust Tester');
    const res = await app.request(`/admin/senders/${key}/trust`, {
      method: 'POST',
      headers: { cookie: maint },
      body: new URLSearchParams({ csrf: csrfOf(page), trusted: 'on', back: 'https://evil.test/' }),
    });
    expect(res.headers.get('location')).toBe('/admin/senders?show=trusted&msg=trusted');
    const list = await (await app.request('/admin/senders?show=trusted', { headers: { cookie: maint } })).text();
    expect(list).toContain('Stop trusting Tester');

    const auth = { authorization: `Bearer ${secret}`, 'content-type': 'application/json' };
    const sent = await json(
      app.request('/api/v1/submissions', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ sendId: sid(), items: [{ kind: 'create', ref: 'a', facts: facts() }] }),
      }),
    );
    expect(submissionStatus(db, key, [sent.items[0].id])[0]?.status).toBe('approved');
    const series = await json(
      app.request('/api/v1/series-submissions', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          kind: 'create',
          sendId: sid(),
          manufacturerKey: 'mfr:micro-trains',
          name: 'State Cars',
          entries: [{ number: '1', label: 'Delaware', productIds: [boxcar] }],
        }),
      }),
    );
    expect(seriesSubmissionStatus(db, key, [series.id])[0]?.status).toBe('approved');

    // Taking trust away: the next send waits.
    const again = await (await app.request('/admin/senders?show=trusted', { headers: { cookie: maint } })).text();
    await app.request(`/admin/senders/${key}/trust`, {
      method: 'POST',
      headers: { cookie: maint },
      body: new URLSearchParams({ csrf: csrfOf(again), back: '/admin/senders?show=trusted' }),
    });
    expect(senderOf(db, key).trusted).toBe(false);
    const waits = await json(
      app.request('/api/v1/submissions', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          sendId: sid(),
          items: [{ kind: 'create', ref: 'b', facts: facts({ catalogNumber: '50007777' }) }],
        }),
      }),
    );
    expect(submissionStatus(db, key, [waits.items[0].id])[0]?.status).toBe('pending');
  });

  it('marks a waiting series from a trusted key, and shows no banner for an unknown msg (Antigravity review of 578988d)', async () => {
    const { db, app, key, boxcar, maint } = await setup();
    setKeyTrusted(db, key, true, 'maint');
    const series = (name: string) =>
      submitSeries(db, refs, key, {
        kind: 'create',
        sendId: sid(),
        manufacturerKey: 'mfr:micro-trains',
        name,
        entries: [{ number: '1', label: 'Delaware', productIds: [boxcar] }],
      });
    const first = series('State Cars');
    if (!first.ok) throw new Error('refused');
    approveTrustedSeries(db, key, first.id);
    const again = series('State cars ');
    if (!again.ok) throw new Error('refused');
    expect(approveTrustedSeries(db, key, again.id)).toBe(false);
    const page = await (await app.request(`/admin/review/series/${again.id}`, { headers: { cookie: maint } })).text();
    expect(page).toContain('<strong>trusted</strong>');
    for (const msg of ['toString', 'constructor', '__proto__']) {
      const senders = await (await app.request(`/admin/senders?msg=${msg}`, { headers: { cookie: maint } })).text();
      expect(senders).not.toContain('native code');
      expect(senders).not.toContain('[object');
    }
  });

  it('approves nothing when a send from before the key was trusted is sent again (Codex adversarial review of 578988d)', async () => {
    const { db, app, key, secret, boxcar } = await setup();
    const auth = { authorization: `Bearer ${secret}`, 'content-type': 'application/json' };
    const product = JSON.stringify({ sendId: sid(), items: [{ kind: 'create', ref: 'a', facts: facts() }] });
    const series = JSON.stringify({
      kind: 'create',
      sendId: sid(),
      manufacturerKey: 'mfr:micro-trains',
      name: 'State Cars',
      entries: [{ number: '1', label: 'Delaware', productIds: [boxcar] }],
    });
    const post = (path: string, body: string) => json(app.request(path, { method: 'POST', headers: auth, body }));
    const sent = await post('/api/v1/submissions', product);
    const sentSeries = await post('/api/v1/series-submissions', series);
    setKeyTrusted(db, key, true, 'maint');
    const again = await post('/api/v1/submissions', product);
    const againSeries = await post('/api/v1/series-submissions', series);
    expect(again).toEqual(sent);
    expect(againSeries).toEqual(sentSeries);
    expect(submissionStatus(db, key, [sent.items[0].id])[0]?.status).toBe('pending');
    expect(seriesSubmissionStatus(db, key, [sentSeries.id])[0]?.status).toBe('pending');
  });
});
