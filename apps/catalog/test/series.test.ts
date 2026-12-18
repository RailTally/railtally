// Series checklists in the community catalog (roadmap 6.3 SR6a; docs/community-catalog.md §6.7):
// sending a series and corrections to one, the checks, review, the public lookups, the change
// feed, the export, and what a product's withdrawal does to the places it fills.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createCatalogApp } from '../src/app.ts';
import { createStaff } from '../src/auth.ts';
import { BUNDLED_SEED_DIR } from '../src/config.ts';
import { openCatalog } from '../src/db.ts';
import { withdrawProduct } from '../src/edit.ts';
import { writeExport } from '../src/export.ts';
import { loadReferences } from '../src/references.ts';
import { pendingCount } from '../src/review.ts';
import {
  approveSeries,
  getPublicSeries,
  getSeries,
  rejectSeries,
  type SeriesSendResult,
  searchSeries,
  seriesChangesSince,
  seriesOfProduct,
  seriesSubmissionStatus,
  submitSeries,
} from '../src/series.ts';
import { authenticateKey, createSubmitterKey } from '../src/submissions.ts';
import { applyUpload, planUpload } from '../src/upload.ts';

const refs = loadReferences(BUNDLED_SEED_DIR);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const csv = (rows: string[][]) => new TextEncoder().encode(rows.map((r) => r.join(',')).join('\n'));
const who = { id: 'staff-1', username: 'maint' };
// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON answers
const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

/** A catalog with four Micro-Trains state cars, a reviewer and a submit key. */
function catalog() {
  const db = openCatalog(':memory:');
  const head = ['category', 'catalog_number', 'name', 'scale'];
  applyUpload(
    db,
    refs,
    planUpload(
      db,
      refs,
      csv([
        head,
        ['rolling_stock', '101 00 010', "40' boxcar Delaware", 'N'],
        ['rolling_stock', '101 00 011', "40' boxcar Delaware rerun", 'N'],
        ['rolling_stock', '101 00 020', "40' boxcar Pennsylvania", 'N'],
        ['rolling_stock', '101 00 030', "40' boxcar New Jersey", 'N'],
      ]),
      {
        manufacturerKey: 'mfr:micro-trains',
        licence: 'CC-BY-4.0',
        credit: 'Data from Micro-Trains',
        permission: 'Test',
        uploadedBy: 'tester',
        fileName: 'test.csv',
      },
    ),
  );
  db.prepare(
    "INSERT INTO accounts (id, username, display_name, role, created_at) VALUES ('staff-1', 'reviewer', 'Reviewer', 'moderator', 0)",
  ).run();
  const id = (n: string) =>
    (db.prepare('SELECT id FROM products WHERE catalog_number = ?').get(n) as { id: string }).id;
  const made = createSubmitterKey(db, { displayName: 'Tester', agreeCc0: true });
  if (!made.ok) throw new Error(made.message);
  const key = authenticateKey(db, `Bearer ${made.key}`);
  if (!key) throw new Error('no key');
  return {
    db,
    key: key.id,
    secret: made.key,
    delaware: id('101 00 010'),
    rerun: id('101 00 011'),
    penn: id('101 00 020'),
    jersey: id('101 00 030'),
  };
}

let sends = 0;
const sid = () => `series-${String(++sends).padStart(6, '0')}`;
const problemsOf = (r: SeriesSendResult) => (r.ok ? [] : r.problems.map((p) => p.message));
const idOf = (r: SeriesSendResult) => {
  if (!r.ok) throw new Error(problemsOf(r).join('; '));
  return r.id;
};

/** A new State Cars series: #1 with both Delawares, #2 Pennsylvania, #3 with no car, a special. */
function sendStateCars(c: ReturnType<typeof catalog>, extra: Record<string, unknown> = {}) {
  return submitSeries(c.db, refs, c.key, {
    kind: 'create',
    sendId: sid(),
    manufacturerKey: 'mfr:micro-trains',
    name: 'State Cars',
    entries: [
      { number: '#1', label: 'Delaware', productIds: [c.delaware, c.rerun] },
      { number: '2', label: 'Pennsylvania', productIds: [c.penn] },
      { number: '3', label: 'New Jersey' },
      { number: 'DC', label: 'District of Columbia', kind: 'special', note: 'NSC members only' },
    ],
    sourceNote: 'The boxes',
    ...extra,
  });
}

function published(c: ReturnType<typeof catalog>) {
  const sub = idOf(sendStateCars(c));
  const decided = approveSeries(c.db, sub, who, {}, '');
  if (!decided.ok) throw new Error(decided.problems.join('; '));
  return { sub, seriesId: decided.seriesId };
}

describe('sending a series', () => {
  it('stores a new series for review, without publishing anything', () => {
    const c = catalog();
    const r = sendStateCars(c);
    expect(r.ok).toBe(true);
    expect(pendingCount(c.db).pending).toBe(1);
    expect(searchSeries(c.db, { q: 'state' })).toEqual([]);
    const [status] = seriesSubmissionStatus(c.db, c.key, [idOf(r)]);
    expect(status).toMatchObject({ status: 'pending', publishedId: null });
  });

  it('refuses a series without a listed maker, a name, or with a number or car twice', () => {
    const c = catalog();
    const bad = submitSeries(c.db, refs, c.key, {
      kind: 'create',
      sendId: sid(),
      manufacturerKey: 'mfr:nobody',
      name: ' ',
      entries: [
        { number: '1', label: 'Delaware', productIds: [c.delaware] },
        { number: '#1', label: 'Delaware again', productIds: [c.delaware] },
        { number: '2', label: '' },
        { number: '3', label: 'Ghost', productIds: ['nope'] },
      ],
    });
    expect(problemsOf(bad)).toEqual([
      'a manufacturer from the built-in lists is required',
      'a name is required',
      `#1 Delaware again: the same number as #1 Delaware`,
      `#1 Delaware again: product ${c.delaware} is already in #1 Delaware`,
      '#2: a name is required',
      "#3 Ghost: product nope isn't in the catalog",
    ]);
    expect(pendingCount(c.db).pending).toBe(0);
  });

  it('answers a repeated send the same way, refuses a reused send id, and supersedes an older send', () => {
    const c = catalog();
    const input = {
      kind: 'create',
      sendId: 'same-send-0001',
      manufacturerKey: 'mfr:micro-trains',
      name: 'State Cars',
      entries: [{ number: '1', label: 'Delaware' }],
    };
    const first = submitSeries(c.db, refs, c.key, input);
    expect(submitSeries(c.db, refs, c.key, input)).toEqual({ ...first, replayed: true });
    expect(problemsOf(submitSeries(c.db, refs, c.key, { ...input, name: 'Other' }))).toEqual([
      'This send id was already used for another send.',
    ]);
    const second = sendStateCars(c);
    expect(seriesSubmissionStatus(c.db, c.key, [idOf(first)])[0]?.status).toBe('superseded');
    expect(seriesSubmissionStatus(c.db, c.key, [idOf(second)])[0]?.status).toBe('pending');
  });

  it('takes sends over HTTP with a submit key, and answers their status', async () => {
    const c = catalog();
    const app = createCatalogApp({
      db: () => c.db,
      refs,
      exportsDir: '/nonexistent',
      publicUrl: 'http://catalog.test',
      ratePerMinute: 1000,
      clientAddress: () => 'peer',
    });
    const post = (path: string, body: unknown, secret: string | null = c.secret) =>
      app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
        body: JSON.stringify(body),
      });
    const body = {
      kind: 'create',
      sendId: sid(),
      manufacturerKey: 'mfr:micro-trains',
      name: 'State Cars',
      entries: [{ number: '1', label: 'Delaware', productIds: [c.delaware] }],
    };
    expect((await post('/api/v1/series-submissions', body, null)).status).toBe(401);
    const res = await post('/api/v1/series-submissions', body);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const bad = await post('/api/v1/series-submissions', { ...body, sendId: sid(), manufacturerKey: '' });
    expect(bad.status).toBe(422);
    expect((await json(post('/api/v1/series-submissions/status', { ids: [id] }))).submissions[0].status).toBe(
      'pending',
    );
    const one = await app.request(`/api/v1/series-submissions/${id}`, {
      headers: { authorization: `Bearer ${c.secret}` },
    });
    expect(((await one.json()) as { status: string }).status).toBe('pending');
  });
});

describe('reviewing a series', () => {
  it('publishes a new series as the community’s, with the reviewer’s corrections offered back', () => {
    const c = catalog();
    const sub = idOf(sendStateCars(c));
    const decided = approveSeries(
      c.db,
      sub,
      who,
      {
        name: 'State Cars',
        description: "Micro-Trains' 40' boxcars",
        places: { 2: { label: 'New Jersey ' }, 0: { drop: [c.rerun] } },
      },
      'Thanks',
    );
    if (!decided.ok) throw new Error(decided.problems.join('; '));
    const s = getSeries(c.db, decided.seriesId);
    expect(s).toMatchObject({
      revision: 1,
      status: 'published',
      manufacturerKey: 'mfr:micro-trains',
      name: 'State Cars',
      description: "Micro-Trains' 40' boxcars",
      source: 'community',
      licence: 'CC0-1.0',
      credits: [],
    });
    expect(s?.entries.map((e) => [e.number, e.label, e.kind, e.note, e.productIds])).toEqual([
      ['1', 'Delaware', 'regular', null, [c.delaware]],
      ['2', 'Pennsylvania', 'regular', null, [c.penn]],
      ['3', 'New Jersey', 'regular', null, []],
      ['DC', 'District of Columbia', 'special', 'NSC members only', []],
    ]);
    const [status] = seriesSubmissionStatus(c.db, c.key, [sub]);
    expect(status).toMatchObject({ status: 'approved', publishedId: decided.seriesId, publishedRevision: 1 });
    expect(status?.published?.entries).toHaveLength(4);
    expect(Object.keys(status?.corrected ?? {})).toEqual(['description', 'place:0']);
    expect(pendingCount(c.db).pending).toBe(0);
  });

  it('refuses a second series of the same maker and name, and flags it as a duplicate', () => {
    const c = catalog();
    published(c);
    const again = sendStateCars(c, { name: 'state  cars' });
    expect(again.ok && again.duplicateOf).toBeTruthy();
    const decided = approveSeries(c.db, idOf(again), who, {}, '');
    expect(decided.ok).toBe(false);
    expect(decided.ok ? [] : decided.problems).toEqual([
      'The catalog already has “State Cars” from this maker: reject this, or rename it.',
    ]);
  });

  it('needs a note to reject', () => {
    const c = catalog();
    const sub = idOf(sendStateCars(c));
    expect(rejectSeries(c.db, sub, who, ' ').ok).toBe(false);
    expect(rejectSeries(c.db, sub, who, 'Not a real series').ok).toBe(true);
    expect(seriesSubmissionStatus(c.db, c.key, [sub])[0]).toMatchObject({
      status: 'rejected',
      reviewNote: 'Not a real series',
    });
  });
});

describe('corrections to a series', () => {
  it('renames, changes, adds and takes out places, and swaps numbers', () => {
    const c = catalog();
    const { seriesId } = published(c);
    const s = getSeries(c.db, seriesId);
    const [de, pa, nj, dc] = s?.entries ?? [];
    const r = submitSeries(c.db, refs, c.key, {
      kind: 'update',
      sendId: sid(),
      seriesId,
      baseRevision: 1,
      name: 'State Cars (40ft)',
      entries: [
        // Unchanged: no change.
        { entryId: de?.id, number: '1', label: 'Delaware', productIds: [c.rerun, c.delaware] },
        // Pennsylvania and New Jersey swap numbers; New Jersey gets its car.
        { entryId: pa?.id, number: '3', label: 'Pennsylvania', productIds: [c.penn] },
        { entryId: nj?.id, number: '2', label: 'New Jersey', productIds: [c.jersey] },
        { number: '4', label: 'Georgia' },
      ],
      remove: [dc?.id],
    });
    const sub = idOf(r);
    const decided = approveSeries(c.db, sub, who, { revision: 1 }, '');
    if (!decided.ok) throw new Error(decided.problems.join('; '));
    const after = getSeries(c.db, seriesId);
    expect(after?.revision).toBe(2);
    expect(after?.name).toBe('State Cars (40ft)');
    expect(after?.entries.map((e) => [e.number, e.label, e.productIds])).toEqual([
      ['1', 'Delaware', [c.delaware, c.rerun].sort()],
      ['3', 'Pennsylvania', [c.penn]],
      ['2', 'New Jersey', [c.jersey]],
      ['4', 'Georgia', []],
    ]);
    // Ordered by position, which the sender gives: the swapped places kept theirs, Georgia went last.
    expect(after?.removedEntryIds).toEqual([dc?.id]);
    expect(seriesChangesSince(c.db, 0).changes.map((x) => [x.id, x.revision])).toEqual([[seriesId, 2]]);
  });

  it('refuses a correction with nothing to change, to a place it doesn’t have, or that puts a car in two places', () => {
    const c = catalog();
    const { seriesId } = published(c);
    const s = getSeries(c.db, seriesId);
    const base = { kind: 'update', seriesId, baseRevision: 1 };
    expect(problemsOf(submitSeries(c.db, refs, c.key, { ...base, sendId: sid() }))).toEqual([
      'nothing to change: the catalog already has this',
    ]);
    expect(
      problemsOf(submitSeries(c.db, refs, c.key, { ...base, sendId: sid(), entries: [{ entryId: 'x', label: 'X' }] })),
    ).toEqual(["place x isn't in this series", 'nothing to change: the catalog already has this']);
    const nj = s?.entries[2];
    expect(
      problemsOf(
        submitSeries(c.db, refs, c.key, {
          ...base,
          sendId: sid(),
          entries: [{ entryId: nj?.id, number: '3', label: 'New Jersey', productIds: [c.penn] }],
        }),
      ),
    ).toEqual([`#3 New Jersey: product ${c.penn} is already in #2 Pennsylvania`]);
  });

  it('refuses a correction based on an older revision, at sending and at approval', () => {
    const c = catalog();
    const { seriesId } = published(c);
    const [, pa, nj] = getSeries(c.db, seriesId)?.entries ?? [];
    // Two corrections from the same revision: the second would undo the first's car.
    const label = idOf(
      submitSeries(c.db, refs, c.key, {
        kind: 'update',
        sendId: sid(),
        seriesId,
        baseRevision: 1,
        entries: [{ entryId: pa?.id, number: '2', label: 'Pennsylvania (PRR)', productIds: [c.penn] }],
      }),
    );
    const other = createSubmitterKey(c.db, { displayName: 'Other', agreeCc0: true });
    if (!other.ok) throw new Error(other.message);
    const otherKey = authenticateKey(c.db, `Bearer ${other.key}`)?.id;
    if (!otherKey) throw new Error('key');
    const car = idOf(
      submitSeries(c.db, refs, otherKey, {
        kind: 'update',
        sendId: sid(),
        seriesId,
        baseRevision: 1,
        entries: [{ entryId: nj?.id, number: '3', label: 'New Jersey', productIds: [c.jersey] }],
      }),
    );
    const first = approveSeries(c.db, car, who, { revision: 1 }, '');
    if (!first.ok) throw new Error(first.problems.join('; '));
    const second = approveSeries(c.db, label, who, { revision: 2 }, '');
    expect(second.ok ? [] : second.problems).toEqual([
      'The series changed since they sent this, and their places would undo those changes: reject it with a note so they check for updates and send it again.',
    ]);
    expect(
      problemsOf(
        submitSeries(c.db, refs, c.key, {
          kind: 'update',
          sendId: sid(),
          seriesId,
          baseRevision: 1,
          entries: [{ entryId: pa?.id, number: '2', label: 'Pennsylvania (PRR)', productIds: [c.penn] }],
        }),
      ),
    ).toEqual([
      'the series changed in the catalog since you last checked: check for updates, then suggest your changes again',
    ]);
  });

  it('refuses a new series with two places at one position', () => {
    const c = catalog();
    const r = submitSeries(c.db, refs, c.key, {
      kind: 'create',
      sendId: sid(),
      manufacturerKey: 'mfr:micro-trains',
      name: 'Doubles',
      entries: [
        { number: '14', label: 'Ohio', position: 14 },
        { number: '14A', label: 'Ohio again', position: 14 },
      ],
    });
    expect(problemsOf(r)).toEqual(['#14A Ohio again: the same position as another place']);
  });

  it('refuses to approve when the series changed while the page was open', () => {
    const c = catalog();
    const { seriesId } = published(c);
    const nj = getSeries(c.db, seriesId)?.entries[2];
    const sub = idOf(
      submitSeries(c.db, refs, c.key, {
        kind: 'update',
        sendId: sid(),
        seriesId,
        baseRevision: 1,
        entries: [{ entryId: nj?.id, number: '3', label: 'New Jersey', productIds: [c.jersey] }],
      }),
    );
    const decided = approveSeries(c.db, sub, who, { revision: 7 }, '');
    expect(decided.ok ? [] : decided.problems).toEqual([
      'The series changed while the page was open. Reload and check again.',
    ]);
  });
});

describe('the public series', () => {
  it('is found by name and maker, by id, and from a product', async () => {
    const c = catalog();
    const { seriesId } = published(c);
    expect(searchSeries(c.db, { q: 'state cars' }).map((s) => s.id)).toEqual([seriesId]);
    expect(searchSeries(c.db, { maker: 'mfr:atlas' })).toEqual([]);
    expect(seriesOfProduct(c.db, c.rerun)).toEqual([
      { seriesId, seriesName: 'State Cars', entryId: expect.any(String), number: '1', label: 'Delaware' },
    ]);
    const app = createCatalogApp({
      db: () => c.db,
      exportsDir: '/nonexistent',
      publicUrl: 'http://catalog.test',
      ratePerMinute: 1000,
      clientAddress: () => 'peer',
    });
    expect((await json(app.request('/api/v1/series?q=state'))).series[0].id).toBe(seriesId);
    expect((await app.request('/api/v1/series')).status).toBe(400);
    expect((await json(app.request(`/api/v1/series/${seriesId}`))).entries).toHaveLength(4);
    expect((await app.request('/api/v1/series/00000000-0000-7000-8000-000000000000')).status).toBe(404);
    expect((await json(app.request(`/api/v1/products/${c.penn}/series`))).series[0].number).toBe('2');
    expect((await json(app.request('/api/v1/series/changes?since=0'))).changes[0].id).toBe(seriesId);
  });

  it('follows a withdrawn product to its replacement, and the series changes with it', () => {
    const c = catalog();
    const { seriesId } = published(c);
    // The Delaware rerun was a duplicate of the first Delaware: its place keeps one link.
    expect(withdrawProduct(c.db, c.rerun, c.delaware, 'duplicate', 'maint').ok).toBe(true);
    // New Jersey (in no place) replaces Pennsylvania: #2 now holds New Jersey.
    expect(withdrawProduct(c.db, c.penn, c.jersey, 'duplicate', 'maint').ok).toBe(true);
    const s = getPublicSeries(c.db, seriesId);
    if (!s || s === 'withdrawn') throw new Error('gone');
    expect(s.revision).toBe(3);
    expect(s.entries.slice(0, 2).map((e) => e.productIds)).toEqual([[c.delaware], [c.jersey]]);
  });

  it('goes into the nightly export, apart from the products', () => {
    const c = catalog();
    const { seriesId } = published(c);
    const root = mkdtempSync(join(tmpdir(), 'rt-series-export-'));
    dirs.push(root);
    const manifest = writeExport(c.db, root);
    expect(manifest.series).toEqual([expect.objectContaining({ path: 'cc0/series.jsonl.gz', series: 1 })]);
    expect(manifest.files.some((f) => f.path.includes('series'))).toBe(false);
    const line = gunzipSync(readFileSync(join(root, 'v1', 'cc0', 'series.jsonl.gz')))
      .toString()
      .trim();
    expect(JSON.parse(line)).toMatchObject({ id: seriesId, name: 'State Cars' });
  });
});

describe('the series Review page', () => {
  it('lists a waiting series and approves it from the form with corrections', async () => {
    const c = catalog();
    const dataDir = mkdtempSync(join(tmpdir(), 'rt-series-review-'));
    dirs.push(dataDir);
    const password = await createStaff(c.db, { username: 'Mod', role: 'moderator' });
    const app = createCatalogApp({
      db: () => c.db,
      admin: { refs, dataDir, backupsDir: join(dataDir, 'backups') },
      exportsDir: join(dataDir, 'exports'),
      publicUrl: 'http://catalog.test',
      ratePerMinute: 1000,
      clientAddress: () => 'peer',
    });
    const login = await app.request('/admin/login', {
      method: 'POST',
      body: new URLSearchParams({ username: 'mod', password }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const sub = idOf(sendStateCars(c, { name: '<i>State</i> Cars' }));
    const queue = await (await app.request('/admin/review', { headers: { cookie } })).text();
    expect(queue).toContain('Review (1)');
    expect(queue).toContain(`/admin/review/series/${sub}`);
    const page = await (await app.request(`/admin/review/series/${sub}`, { headers: { cookie } })).text();
    expect(page).toContain('&lt;i&gt;State&lt;/i&gt; Cars');
    expect(page).not.toContain('<i>State</i>');
    const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1] ?? '';
    const rejected = await app.request(`/admin/review/series/${sub}`, {
      method: 'POST',
      headers: { cookie },
      body: new URLSearchParams({ csrf, decision: 'reject', note: '' }),
    });
    expect(rejected.status).toBe(400);
    expect(await rejected.text()).toContain('Say why');
    const res = await app.request(`/admin/review/series/${sub}`, {
      method: 'POST',
      headers: { cookie },
      body: new URLSearchParams({
        csrf,
        name: 'State Cars',
        'p:1:label': 'Pennsylvania',
        'p:3:kind': 'regular',
        [`drop:0:${c.rerun}`]: 'on',
        decision: 'approve',
      }),
    });
    expect(res.status).toBe(303);
    const [status] = seriesSubmissionStatus(c.db, c.key, [sub]);
    expect(status?.status).toBe('approved');
    expect(status?.published?.name).toBe('State Cars');
    expect(status?.published?.entries[3]?.kind).toBe('regular');
    expect(status?.published?.entries[0]?.productIds).toEqual([c.delaware]);
  });
});
