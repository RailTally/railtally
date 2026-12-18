// Sending from RailTally (docs/community-catalog.md §6.2, §7.1; decided 2026-12-11): submit keys,
// batches with their checks, status answers and the bulk lookup.

import { describe, expect, it } from 'vitest';
import { createCatalogApp } from '../src/app.ts';
import { BUNDLED_SEED_DIR } from '../src/config.ts';
import { type CatalogDb, openCatalog } from '../src/db.ts';
import { withdrawProduct } from '../src/edit.ts';
import { loadReferences } from '../src/references.ts';
import {
  authenticateKey,
  createSubmitterKey,
  lookupProducts,
  MAX_PENDING_PER_KEY,
  submissionStatus,
  submitBatch,
} from '../src/submissions.ts';
import { applyUpload, planUpload, type UploadOptions } from '../src/upload.ts';

const refs = loadReferences(BUNDLED_SEED_DIR);
// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON answers
const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();
const csv = (rows: string[][]) => new TextEncoder().encode(rows.map((r) => r.join(',')).join('\n'));
const upload = (maker: string): UploadOptions => ({
  manufacturerKey: maker,
  licence: 'CC-BY-4.0',
  permission: 'Test',
  uploadedBy: 'tester',
  fileName: 'test.csv',
});

/** A catalog with one Atlas hopper (UPC 036000291452) and one Kato track piece. */
function catalog(): { db: CatalogDb; hopper: string; track: string } {
  const db = openCatalog(':memory:');
  const head = ['category', 'catalog_number', 'name', 'scale', 'road_name', 'road_number', 'upc'];
  applyUpload(
    db,
    refs,
    planUpload(
      db,
      refs,
      csv([head, ['rolling_stock', '50005840', 'Covered hopper', 'N', 'CN', '378211', '036000291452']]),
      upload('mfr:atlas'),
    ),
  );
  applyUpload(
    db,
    refs,
    planUpload(db, refs, csv([head, ['track', '20-000', 'Straight 248 mm', 'N', '', '', '']]), upload('mfr:kato')),
  );
  const id = (n: string) =>
    (db.prepare('SELECT id FROM products WHERE catalog_number = ?').get(n) as { id: string }).id;
  return { db, hopper: id('50005840'), track: id('20-000') };
}

const keyFor = (db: CatalogDb) => {
  const made = createSubmitterKey(db, { displayName: 'Tester', agreeCc0: true });
  if (!made.ok) throw new Error(made.message);
  const key = authenticateKey(db, `Bearer ${made.key}`);
  if (!key) throw new Error('no key');
  return { secret: made.key, id: key.id };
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
const create = (ref: string, extra: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => ({
  kind: 'create',
  ref,
  facts: facts(extra),
  ...more,
});
let sends = 0;
const sid = () => `send-${String(++sends).padStart(6, '0')}`;
const problemsOf = (r: ReturnType<typeof submitBatch>) => (r.ok ? [] : r.problems.map((p) => `${p.ref}: ${p.message}`));

describe('submit keys', () => {
  it('needs a display name and the CC0 agreement, and keeps only the hash', () => {
    const { db } = catalog();
    expect(createSubmitterKey(db, { displayName: 'Sam' }).ok).toBe(false);
    expect(createSubmitterKey(db, { displayName: '  ', agreeCc0: true }).ok).toBe(false);
    const made = createSubmitterKey(db, { displayName: ' Sam\u0000 C ', agreeCc0: true });
    if (!made.ok) throw new Error('refused');
    expect(made.key).toMatch(/^rtk_/);
    const row = db.prepare('SELECT * FROM submitter_keys').get() as Record<string, unknown>;
    expect(row.display_name).toBe('Sam C');
    expect(JSON.stringify(row)).not.toContain(made.key);
    expect(authenticateKey(db, `Bearer ${made.key}`)?.displayName).toBe('Sam C');
    expect(authenticateKey(db, 'Bearer rtk_somethingelse_abcdefghijkl')).toBeNull();
    expect(authenticateKey(db, made.key)).toBeNull();
  });
});

describe('a batch from RailTally', () => {
  it('requires a manufacturer from the built-in lists and a catalog number, and refuses the whole batch', () => {
    const { db } = catalog();
    const { id } = keyFor(db);
    const r = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [
        create('good'),
        create('nomaker', { manufacturerKey: 'mfr:my-own-shop' }),
        create('nonumber', { catalogNumber: ' - ' }),
        create('noname', { name: ' ' }),
      ],
    });
    expect(problemsOf(r)).toEqual([
      'nomaker: a manufacturer from the built-in lists, or the name of a new one, is required',
      'nonumber: a catalog number is required',
      'noname: a name is required',
    ]);
    expect(db.prepare('SELECT count(*) AS n FROM submissions').get()).toEqual({ n: 0 });
  });

  it('stores a good batch as pending, moving unknown list keys to unlisted', () => {
    const { db } = catalog();
    const { id } = keyFor(db);
    const r = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [
        create(
          'a',
          {
            carTypeKey: 'car_type:not-a-real-one',
            reportingMark: 'gatx',
            release: { on: '2024-03-01', precision: 'month' },
          },
          { sourceNote: 'the box', unlisted: [{ field: 'paintSchemeKey', text: 'x' }] },
        ),
      ],
    });
    // paintSchemeKey isn't a list field: the batch is refused before anything is checked.
    expect(r.ok).toBe(false);
    const ok = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [
        create(
          'a',
          {
            carTypeKey: 'car_type:not-a-real-one',
            reportingMark: 'gatx',
            release: { on: '2024-03-01', precision: 'month' },
          },
          { sourceNote: 'the box', unlisted: [{ field: 'prototypeModelKey', text: 'ACF 4650' }] },
        ),
      ],
    });
    expect(problemsOf(ok)).toEqual([]);
    const row = db.prepare('SELECT * FROM submissions').get() as Record<string, string>;
    expect(row.status).toBe('pending');
    expect(row.kind).toBe('create');
    expect(row.catalog_number_norm).toBe('50009999');
    expect(row.source_note).toBe('the box');
    const data = JSON.parse(row.data as string);
    expect(data.carTypeKey).toBeNull();
    expect(data.reportingMark).toBe('GATX');
    expect(JSON.parse(row.unlisted as string)).toEqual([
      { field: 'prototypeModelKey', text: 'ACF 4650' },
      { field: 'carTypeKey', text: 'car_type:not-a-real-one' },
    ]);
  });

  it('stores a retired list key as its replacement (Antigravity review of cc8fc76)', () => {
    const { db } = catalog();
    const { id } = keyFor(db);
    const ok = submitBatch(db, refs, id, { sendId: sid(), items: [create('a', { carTypeKey: 'car_type:boxcar-40' })] });
    expect(problemsOf(ok)).toEqual([]);
    const row = db.prepare('SELECT * FROM submissions').get() as Record<string, string>;
    expect(JSON.parse(row.data as string).carTypeKey).toBe('car_type:boxcar');
    expect(JSON.parse(row.unlisted as string)).toEqual([]);
  });

  it('checks marks, barcodes, prices, product lines of another maker and repeated refs', () => {
    const { db } = catalog();
    const { id } = keyFor(db);
    const r = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [
        create('a', { reportingMark: 'TOOLONGX' }),
        create('b', { identifiers: [{ kind: 'upc', value: '036000291453' }] }),
        create('c', { release: { msrpMinor: 2795 } }),
        create('d', { productLineKey: 'line:atlas-master', manufacturerKey: 'mfr:kato' }),
        create('d'),
      ],
    });
    expect(problemsOf(r)).toEqual([
      'd: the same ref is used twice in this batch',
      'a: reporting mark "TOOLONGX" isn\'t 1-6 letters',
      'b: UPC "036000291453" has a wrong check digit',
      'c: an MSRP needs its currency, and only then',
      'd: productLineKey "line:atlas-master" belongs to another manufacturer',
    ]);
  });

  it('a pack and the new pieces sent with it are one group; pieces already in the catalog go by id', () => {
    const { db, track } = catalog();
    const { id } = keyFor(db);
    const kato = { category: 'track', manufacturerKey: 'mfr:kato', roadNameKey: null, roadNumber: null };
    const r = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [
        create('pack', {
          ...kato,
          catalogNumber: '20-850',
          name: 'Variety pack',
          contents: [
            { productId: track, quantity: 4 },
            { ref: 'piece', quantity: 2 },
          ],
        }),
        create('piece', { ...kato, catalogNumber: '20-020', name: 'Curve' }),
        create('alone', { catalogNumber: '50001111' }),
      ],
    });
    if (!r.ok) throw new Error(problemsOf(r).join('\n'));
    const [pack, piece, alone] = r.items;
    expect(pack?.groupId).toBe(piece?.groupId);
    expect(alone?.groupId).not.toBe(pack?.groupId);
    const data = JSON.parse(
      (db.prepare('SELECT data FROM submissions WHERE id = ?').get(pack?.id) as { data: string }).data,
    );
    expect(data.contents).toEqual([
      { productId: track, quantity: 4 },
      { submissionId: piece?.id, quantity: 2 },
    ]);
  });

  it('refuses a piece without a maker or number, non-track in a track pack, and packs holding each other', () => {
    const { db, hopper } = catalog();
    const { id } = keyFor(db);
    const kato = { category: 'track', manufacturerKey: 'mfr:kato', roadNameKey: null, roadNumber: null };
    const r = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [
        create('pack', {
          ...kato,
          catalogNumber: '20-850',
          contents: [{ productId: hopper }, { ref: 'piece' }, { ref: 'nowhere' }, { productId: 'nope' }],
        }),
        create('piece', { ...kato, catalogNumber: '' }),
        create('x', { catalogNumber: '1', contents: [{ ref: 'y' }] }),
        create('y', { catalogNumber: '2', contents: [{ ref: 'x' }] }),
      ],
    });
    expect(problemsOf(r)).toEqual([
      'pack: a track pack holds only track',
      'pack: piece "nowhere" isn\'t a new product in this batch',
      "pack: piece nope isn't in the catalog",
      'piece: a catalog number is required',
      "x: a pack or set can't hold another pack or set",
      "y: a pack or set can't hold another pack or set",
      'x: packs hold each other',
    ]);
  });

  it('takes a suggested manufacturer by name, and a set piece with no number only with its set (2026-12-12)', () => {
    const { db } = catalog();
    const { id } = keyFor(db);
    const suggested = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [
        create('a', { manufacturerKey: '' }, { unlisted: [{ field: 'manufacturerKey', text: 'Jackson Railcar' }] }),
        // Its line is checked against the maker the reviewer picks, not refused now.
        create(
          'b',
          { manufacturerKey: '', productLineKey: 'line:atlas-master', catalogNumber: 'X2' },
          { unlisted: [{ field: 'manufacturerKey', text: 'Jackson Railcar' }] },
        ),
      ],
    });
    expect(problemsOf(suggested)).toEqual([]);
    const r = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [
        create('alone', { catalogNumber: '', inSetOnly: true }),
        create('numbered', { catalogNumber: '123', inSetOnly: true }),
        create('both', { manufacturerKey: 'mfr:atlas' }, { unlisted: [{ field: 'manufacturerKey', text: 'Atlas' }] }),
        create('set', { catalogNumber: '10764', contents: [{ ref: 'numbered' }] }),
      ],
    });
    expect(problemsOf(r)).toEqual([
      'numbered: a piece sold only in a set has no catalog number of its own',
      'both: manufacturerKey is given both as a list entry and as text',
      'alone: a piece sold only in a set is sent with the set that holds it',
    ]);
  });

  it('marks probable duplicates: same natural key, leading zeros, a shared barcode', () => {
    const { db, hopper } = catalog();
    const { id } = keyFor(db);
    const r = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [
        create('same', { catalogNumber: '50005840', roadNumber: '378211' }),
        create('zeros', { catalogNumber: '050005840', roadNumber: '999' }),
        create('barcode', { catalogNumber: '7', identifiers: [{ kind: 'upc', value: '036000291452' }] }),
        create('new', { catalogNumber: '8' }),
      ],
    });
    if (!r.ok) throw new Error(problemsOf(r).join('\n'));
    expect(r.items.map((i) => i.duplicateOf)).toEqual([hopper, hopper, hopper, null]);
  });

  it('a newer send from the same key supersedes a waiting one, unless it waits in a group', () => {
    const { db, track } = catalog();
    const { id } = keyFor(db);
    const other = keyFor(db);
    const first = submitBatch(db, refs, id, { sendId: sid(), items: [create('a')] });
    const theirs = submitBatch(db, refs, other.id, { sendId: sid(), items: [create('a')] });
    const kato = { category: 'track', manufacturerKey: 'mfr:kato', roadNameKey: null, roadNumber: null };
    const grouped = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [
        create('pack', { ...kato, catalogNumber: '20-850', contents: [{ productId: track }, { ref: 'piece' }] }),
        create('piece', { ...kato, catalogNumber: '20-020' }),
      ],
    });
    submitBatch(db, refs, id, {
      sendId: sid(),
      items: [create('a', { name: 'Covered hopper, corrected' }), create('p', { ...kato, catalogNumber: '20-020' })],
    });
    const status = (r: ReturnType<typeof submitBatch>, i = 0) =>
      r.ok
        ? (db.prepare('SELECT status FROM submissions WHERE id = ?').get(r.items[i]?.id) as { status: string }).status
        : 'refused';
    expect(status(first)).toBe('superseded');
    expect(status(theirs)).toBe('pending');
    expect(status(grouped, 1)).toBe('pending');
  });

  it('refuses a key with too many submissions waiting', () => {
    const { db } = catalog();
    const { id } = keyFor(db);
    const first = submitBatch(db, refs, id, { sendId: sid(), items: [create('a')] });
    expect(first.ok).toBe(true);
    db.prepare(
      "INSERT INTO submission_batches (id, submitter_key_id, send_id, digest, result, created_at) VALUES ('b', ?, 'filler-send', '', '{}', 1)",
    ).run(id);
    db.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO submissions (id, batch_id, group_id, kind, manufacturer_key, catalog_number_norm, data, submitter_key_id, created_at)
       SELECT 'x' || i, 'b', 'g' || i, 'create', 'mfr:atlas', 'c' || i, '{}', ?, 1 FROM n`,
    ).run(MAX_PENDING_PER_KEY, id);
    expect(
      problemsOf(submitBatch(db, refs, id, { sendId: sid(), items: [create('b', { catalogNumber: '3' })] })),
    ).toEqual(['null: Too many submissions are waiting for review. Try again later.']);
  });
});

describe('a correction from RailTally', () => {
  it('keeps only the facts that change, with the catalog values they replace', () => {
    const { db, hopper } = catalog();
    const { id } = keyFor(db);
    const r = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [
        {
          kind: 'update',
          ref: 'u',
          productId: hopper,
          baseRevision: 1,
          changes: { roadNumber: '378212', name: 'Covered hopper', reportingMark: 'cn' },
        },
      ],
    });
    if (!r.ok) throw new Error(problemsOf(r).join('\n'));
    const row = db.prepare('SELECT * FROM submissions').get() as Record<string, string>;
    expect(row.kind).toBe('update');
    expect(row.product_id).toBe(hopper);
    expect(JSON.parse(row.data as string)).toEqual({
      changes: { roadNumber: { from: '378211', to: '378212' }, reportingMark: { from: null, to: 'CN' } },
    });
    expect(row.road_number_norm).toBe('378212');
  });

  it("can't clear the manufacturer or catalog number, change nothing, or name a withdrawn product", () => {
    const { db, hopper, track } = catalog();
    const { id } = keyFor(db);
    withdrawProduct(db, track, null, 'test', 'tester');
    const r = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [
        { kind: 'update', ref: 'maker', productId: hopper, baseRevision: 1, changes: { manufacturerKey: '' } },
        { kind: 'update', ref: 'number', productId: hopper, baseRevision: 1, changes: { catalogNumber: '' } },
        { kind: 'update', ref: 'same', productId: hopper, baseRevision: 1, changes: { roadNumber: '378211' } },
        { kind: 'update', ref: 'newer', productId: hopper, baseRevision: 9, changes: { name: 'x' } },
        { kind: 'update', ref: 'gone', productId: track, baseRevision: 1, changes: { name: 'x' } },
      ],
    });
    expect(problemsOf(r)).toEqual([
      'maker: a manufacturer from the built-in lists, or the name of a new one, is required',
      'number: a catalog number is required',
      'same: nothing to change: the catalog already has these values',
      "newer: the revision it was based on is newer than the catalog's",
      "gone: that product isn't in the catalog (or was withdrawn)",
    ]);
  });
});

describe('status answers', () => {
  const approve = (db: CatalogDb, submission: string, productId: string, extra: Record<string, unknown> = {}) =>
    db
      .prepare(
        "UPDATE submissions SET status = 'approved', published_id = ?, published_revision = 1, published = ?, corrected = ? WHERE id = ?",
      )
      .run(productId, JSON.stringify({ id: productId, name: 'Covered hopper', ...extra }), '{"name":"x"}', submission);

  it("answers only a key's own submissions, with the approved snapshot", () => {
    const { db, hopper } = catalog();
    const mine = keyFor(db);
    const theirs = keyFor(db);
    const r = submitBatch(db, refs, mine.id, { sendId: sid(), items: [create('a')] });
    if (!r.ok) throw new Error('refused');
    const sub = r.items[0]?.id as string;
    expect(submissionStatus(db, theirs.id, [sub])).toEqual([]);
    expect(submissionStatus(db, mine.id, [sub])[0]?.status).toBe('pending');
    approve(db, sub, hopper);
    const s = submissionStatus(db, mine.id, [sub])[0];
    expect(s).toMatchObject({ status: 'approved', publishedId: hopper, publishedRevision: 1, withdrawn: false });
    expect(s?.published).toEqual({ id: hopper, name: 'Covered hopper' });
    expect(s?.corrected).toEqual({ name: 'x' });
  });

  it('gives no facts once the product, followed through its replacements, was withdrawn with none (review of 4a2e4e1)', () => {
    const { db, hopper, track } = catalog();
    const { id } = keyFor(db);
    const r = submitBatch(db, refs, id, { sendId: sid(), items: [create('a')] });
    if (!r.ok) throw new Error('refused');
    const sub = r.items[0]?.id as string;
    approve(db, sub, hopper);
    // The hopper is a duplicate of the track piece (a test), which is then withdrawn with no replacement.
    withdrawProduct(db, hopper, track, 'test', 'tester');
    expect(submissionStatus(db, id, [sub])[0]?.withdrawn).toBe(false);
    withdrawProduct(db, track, null, 'test', 'tester');
    const s = submissionStatus(db, id, [sub])[0];
    expect(s).toMatchObject({ withdrawn: true, published: null, corrected: null, publishedId: null });
  });

  it('says an approved product still waits for a built-in list entry', () => {
    const { db, hopper } = catalog();
    const { id } = keyFor(db);
    const r = submitBatch(db, refs, id, { sendId: sid(), items: [create('a')] });
    if (!r.ok) throw new Error('refused');
    const sub = r.items[0]?.id as string;
    approve(db, sub, hopper);
    db.prepare("UPDATE products SET status = 'needs_reference' WHERE id = ?").run(hopper);
    expect(submissionStatus(db, id, [sub])[0]).toMatchObject({ waitingForListEntry: true, published: null });
  });
});

describe('bulk lookup', () => {
  it('finds exact matches and lists similar numbers of the maker', () => {
    const { db, hopper } = catalog();
    expect(
      lookupProducts(db, {
        items: [
          { maker: 'mfr:atlas', catalog: '50005840', road: '378211' },
          { maker: 'mfr:atlas', catalog: '050005840', road: '1' },
          { maker: 'mfr:kato', catalog: '50005840' },
          { maker: 'mfr:atlas', catalog: '' },
        ],
      }),
    ).toEqual([
      { productId: hopper, revision: 1, similar: [] },
      { productId: null, revision: null, similar: [hopper] },
      { productId: null, revision: null, similar: [] },
      { productId: null, revision: null, similar: [] },
    ]);
    expect(lookupProducts(db, { items: [] })).toBeNull();
    expect(lookupProducts(db, { items: Array(101).fill({ maker: 'mfr:atlas', catalog: '1' }) })).toBeNull();
  });
});

describe('the sending API', () => {
  const service = () => {
    const c = catalog();
    const app = createCatalogApp({
      db: () => c.db,
      refs,
      exportsDir: 'nowhere',
      publicUrl: 'https://catalog.example',
      ratePerMinute: 1000,
      clientAddress: (req) => req.headers.get('x-test-peer') ?? 'x',
    });
    return { ...c, app };
  };
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    new Request(`http://catalog.example${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  it('makes a key, takes a batch, answers its status, and never caches keyed answers', async () => {
    const { app } = service();
    const made = await app.request(post('/api/v1/submitter-keys', { displayName: 'Tester', agreeCc0: true }));
    expect(made.status).toBe(201);
    const { key } = await json(made);
    expect((await app.request(post('/api/v1/submissions', { sendId: sid(), items: [create('a')] }))).status).toBe(401);
    const auth = { authorization: `Bearer ${key}` };
    const refused = await app.request(
      post('/api/v1/submissions', { sendId: sid(), items: [create('a', { catalogNumber: '' })] }, auth),
    );
    expect(refused.status).toBe(422);
    expect((await json(refused)).problems).toEqual([{ ref: 'a', message: 'a catalog number is required' }]);
    const sent = await app.request(post('/api/v1/submissions', { sendId: sid(), items: [create('a')] }, auth));
    expect(sent.status).toBe(201);
    expect(sent.headers.get('cache-control')).toBe('no-store');
    const sub = (await json(sent)).items[0].id;
    const one = await app.request(`/api/v1/submissions/${sub}`, { headers: auth });
    expect(one.headers.get('cache-control')).toBe('no-store');
    expect((await json(one)).status).toBe('pending');
    expect((await app.request(`/api/v1/submissions/${sub}`)).status).toBe(401);
    const many = await json(app.request(post('/api/v1/submissions/status', { ids: [sub, 'other'] }, auth)));
    expect(many.submissions.map((s: { id: string }) => s.id)).toEqual([sub]);
    const looked = await app.request(post('/api/v1/lookup', { items: [{ maker: 'mfr:atlas', catalog: '50005840' }] }));
    expect(looked.status).toBe(200);
    expect(looked.headers.get('cache-control')).toBe('no-store');
  });

  it('refuses a blocked key, and limits new keys per address and sends per key', async () => {
    const { app, db } = service();
    const key = async (peer: string) =>
      app.request(post('/api/v1/submitter-keys', { displayName: 'T', agreeCc0: true }, { 'x-test-peer': peer }));
    for (let i = 0; i < 5; i++) expect((await key('a')).status).toBe(201);
    expect((await key('a')).status).toBe(429);
    const { key: secret } = await json(key('b'));
    const auth = { authorization: `Bearer ${secret}` };
    for (let i = 0; i < 10; i++)
      expect(
        (await app.request(post('/api/v1/submissions', { sendId: sid(), items: [create(`a${i}`)] }, auth))).status,
      ).toBe(201);
    expect((await app.request(post('/api/v1/submissions', { sendId: sid(), items: [create('z')] }, auth))).status).toBe(
      429,
    );
    db.prepare('UPDATE submitter_keys SET blocked_at = 1').run();
    expect((await app.request(`/api/v1/submissions/x`, { headers: auth })).status).toBe(403);
  });
});

describe('retries and replacements (Codex adversarial review of d9052b4)', () => {
  it('the same send again answers the same and changes nothing, even after a newer one', () => {
    const { db, track } = catalog();
    const { id } = keyFor(db);
    const kato = { category: 'track', manufacturerKey: 'mfr:kato', roadNameKey: null, roadNumber: null };
    const pack = {
      sendId: 'pack-send-1',
      items: [
        create('pack', { ...kato, catalogNumber: '20-850', contents: [{ productId: track }, { ref: 'piece' }] }),
        create('piece', { ...kato, catalogNumber: '20-020' }),
      ],
    };
    const first = submitBatch(db, refs, id, pack);
    const old = { sendId: 'old-send-01', items: [create('a')] };
    submitBatch(db, refs, id, old);
    const newer = submitBatch(db, refs, id, { sendId: 'new-send-01', items: [create('a', { name: 'Corrected' })] });
    const count = () => (db.prepare('SELECT count(*) AS n FROM submissions').get() as { n: number }).n;
    const before = count();
    expect(submitBatch(db, refs, id, pack)).toEqual({ ...first, replayed: true });
    // A late retry of the older send can't push the newer one aside.
    submitBatch(db, refs, id, old);
    expect(count()).toBe(before);
    if (!newer.ok) throw new Error('refused');
    expect(
      (db.prepare('SELECT status FROM submissions WHERE id = ?').get(newer.items[0]?.id) as { status: string }).status,
    ).toBe('pending');
    expect(problemsOf(submitBatch(db, refs, id, { sendId: 'old-send-01', items: [create('b')] }))).toEqual([
      'null: This send id was already used for another send.',
    ]);
    // Another key may use the same send id.
    expect(submitBatch(db, refs, keyFor(db).id, old).ok).toBe(true);
  });

  it('refuses a correction to a product the catalog replaced, naming the replacement', () => {
    const { db, hopper, track } = catalog();
    const { id } = keyFor(db);
    withdrawProduct(db, hopper, track, 'test', 'tester');
    const r = submitBatch(db, refs, id, {
      sendId: sid(),
      items: [{ kind: 'update', ref: 'u', productId: hopper, baseRevision: 1, changes: { name: 'x' } }],
    });
    expect(r.ok ? [] : r.problems).toEqual([
      {
        ref: 'u',
        message: 'the catalog replaced that product with another: check its facts and suggest the correction again',
        replacedBy: track,
      },
    ]);
  });
});
