// Crediting contributors (docs/community-catalog.md §6.8; the maintainer, 2026-12-19): public
// display names that are unique, who added and last changed a product, and the leaderboard.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { createCatalogApp } from '../src/app.ts';
import { BUNDLED_SEED_DIR } from '../src/config.ts';
import { leaderboard, productCredit } from '../src/contributors.ts';
import { MIGRATIONS, openCatalog } from '../src/db.ts';
import { loadReferences } from '../src/references.ts';
import { assignPublicName, setKeyBlocked, setKeyTrusted, setNameHidden } from '../src/review.ts';
import { authenticateKey, changeCredit, checkPublicName, createSubmitterKey, submitBatch } from '../src/submissions.ts';
import { approveTrustedSend } from '../src/trusted.ts';

const refs = loadReferences(BUNDLED_SEED_DIR);

function newKey(db: ReturnType<typeof openCatalog>, name: string, credit?: boolean) {
  const made = createSubmitterKey(db, {
    displayName: name,
    agreeCc0: true,
    ...(credit === undefined ? {} : { credit, agreePublic: credit }),
  });
  if (!made.ok) throw new Error(made.message);
  const key = authenticateKey(db, `Bearer ${made.key}`);
  if (!key) throw new Error('no key');
  setKeyTrusted(db, key.id, true, 'maint');
  return key.id;
}

let n = 0;
const facts = (extra: Record<string, unknown> = {}) => ({
  category: 'rolling_stock',
  manufacturerKey: 'mfr:atlas',
  catalogNumber: `5000${String(++n).padStart(4, '0')}`,
  name: 'Covered hopper',
  scaleKey: 'scale:n',
  roadNameKey: 'road:cn',
  roadNumber: String(1000 + n),
  ...extra,
});
/** Sends and publishes products as a trusted key; returns the new product ids. */
function publish(db: ReturnType<typeof openCatalog>, keyId: string, items: unknown[]) {
  const r = submitBatch(db, refs, keyId, { sendId: `send-${String(++n).padStart(6, '0')}`, items });
  if (!r.ok) throw new Error(JSON.stringify(r.problems));
  approveTrustedSend(db, refs, keyId, r.batchId);
  return db
    .prepare('SELECT id FROM products ORDER BY created_at, id')
    .all()
    .map((x) => (x as { id: string }).id);
}

describe('public display names', () => {
  it('are unique whatever the capitals, accents, spaces or punctuation', () => {
    const db = openCatalog(':memory:');
    newKey(db, 'Ben R', true);
    for (const same of ['ben r', 'BÉN  R.', 'b-e-n r'])
      expect(
        createSubmitterKey(db, { displayName: same, agreeCc0: true, credit: true, agreePublic: true }),
      ).toMatchObject({
        ok: false,
        code: 'taken',
      });
    expect(checkPublicName(db, 'Sam')).toMatchObject({ ok: true, name: 'Sam' });
    expect(checkPublicName(db, 'ben r')).toMatchObject({ ok: false, code: 'taken' });
  });

  it('can’t be a staff-looking name, a link, or taken without the tick', () => {
    const db = openCatalog(':memory:');
    const ask = (displayName: string, agreePublic = true) =>
      createSubmitterKey(db, { displayName, agreeCc0: true, credit: true, agreePublic });
    expect(ask('Admin')).toMatchObject({ ok: false, code: 'reserved' });
    expect(ask('me@example.com')).toMatchObject({ ok: false, code: 'link' });
    expect(ask('Sam', false)).toMatchObject({ ok: false, code: 'agree' });
    expect(ask('Sam')).toMatchObject({ ok: true });
  });

  it('stay private for an install that doesn’t ask to be credited, and for keys from before', () => {
    const db = openCatalog(':memory:');
    newKey(db, 'Quiet'); // an older install: no credit choice sent
    const key = newKey(db, 'Quiet', false); // a newer one that chose anonymous
    expect(authenticateKey(db, 'Bearer nope')).toBeNull();
    const row = db.prepare('SELECT credit_public_at, credit_decided_at FROM submitter_keys').all() as {
      credit_public_at: number | null;
      credit_decided_at: number | null;
    }[];
    expect(row[0]).toEqual({ credit_public_at: null, credit_decided_at: null });
    expect(row[1]?.credit_public_at).toBeNull();
    expect(row[1]?.credit_decided_at).not.toBeNull();
    // Anonymous names may repeat; a public one can then still take that name.
    expect(checkPublicName(db, 'Quiet')).toMatchObject({ ok: true });
    expect(key).toBeTruthy();
  });

  it('can be changed: renamed, hidden, shown again; a hidden name stays hidden until the maintainer allows it', () => {
    const db = openCatalog(':memory:');
    const a = newKey(db, 'Alex', true);
    newKey(db, 'Sam', true);
    expect(changeCredit(db, a, { displayName: 'sam' })).toMatchObject({ ok: false, code: 'taken' });
    expect(changeCredit(db, a, { displayName: 'Alexis' })).toEqual({ ok: true, displayName: 'Alexis', credit: true });
    expect(changeCredit(db, a, { credit: false })).toEqual({ ok: true, displayName: 'Alexis', credit: false });
    // Going public again needs the tick.
    expect(changeCredit(db, a, { credit: true })).toMatchObject({ ok: false, code: 'agree' });
    expect(changeCredit(db, a, { credit: true, agreePublic: true })).toMatchObject({ ok: true, credit: true });
    db.prepare('UPDATE submitter_keys SET name_hidden_at = 1, credit_public_at = NULL WHERE id = ?').run(a);
    expect(changeCredit(db, a, { credit: true, agreePublic: true })).toMatchObject({ ok: false, code: 'hidden' });
  });
});

describe('who added and changed a product', () => {
  it('records the sender of a new product and of a correction, shown by name only when credited', () => {
    const db = openCatalog(':memory:');
    const sam = newKey(db, 'Sam', true);
    const quiet = newKey(db, 'Quiet', false);
    const [first] = publish(db, sam, [{ kind: 'create', ref: 'a', facts: facts() }]);
    expect(productCredit(db, first as string)).toMatchObject({
      createdBy: { kind: 'person', name: 'Sam' },
      edited: null,
    });
    publish(db, quiet, [
      { kind: 'update', ref: 'u', productId: first, baseRevision: 1, changes: { paintScheme: 'Black' } },
    ]);
    expect(productCredit(db, first as string)?.edited?.by).toEqual({ kind: 'anonymous' });
    // Blocking a key stops its name being shown; hiding does too.
    setKeyBlocked(db, sam, true, '', 'maint');
    expect(productCredit(db, first as string)?.createdBy).toEqual({ kind: 'anonymous' });
  });

  it('credits staff edits and uploads to the team or the maker', () => {
    const db = openCatalog(':memory:');
    db.prepare(
      "INSERT INTO products (id, category, manufacturer_key, catalog_number, catalog_number_norm, name, source, licence, status, created_at, updated_at) VALUES ('m', 'rolling_stock', 'mfr:atlas', '1', '1', 'x', 'manufacturer', 'CC-BY-4.0', 'published', 1, 1)",
    ).run();
    db.prepare(
      "INSERT INTO products (id, category, manufacturer_key, catalog_number, catalog_number_norm, name, source, licence, status, created_at, updated_at) VALUES ('c', 'rolling_stock', 'mfr:atlas', '2', '2', 'x', 'community', 'CC0-1.0', 'published', 1, 1)",
    ).run();
    expect(productCredit(db, 'm')?.createdBy).toEqual({ kind: 'maker' });
    expect(productCredit(db, 'c')?.createdBy).toEqual({ kind: 'team' });
    db.prepare("UPDATE products SET edited_at = 5 WHERE id = 'c'").run();
    expect(productCredit(db, 'c')?.edited).toEqual({ at: 5, by: { kind: 'team' } });
  });
});

describe('the leaderboard', () => {
  it('counts products added and corrections per credited person, with everyone else together', () => {
    const db = openCatalog(':memory:');
    const sam = newKey(db, 'Sam', true);
    const alex = newKey(db, 'Alex', true);
    const quiet = newKey(db, 'Quiet', false);
    const [h1] = publish(db, sam, [
      { kind: 'create', ref: 'a', facts: facts() },
      { kind: 'create', ref: 'b', facts: facts() },
    ]);
    publish(db, alex, [{ kind: 'create', ref: 'c', facts: facts({ scaleKey: 'scale:ho' }) }]);
    publish(db, quiet, [{ kind: 'create', ref: 'd', facts: facts() }]);
    publish(db, alex, [{ kind: 'update', ref: 'u', productId: h1, baseRevision: 1, changes: { paintScheme: 'Red' } }]);
    expect(leaderboard(db)).toMatchObject({
      rows: [
        { name: 'Sam', added: 2, corrections: 0 },
        { name: 'Alex', added: 1, corrections: 1 },
      ],
      anonymous: { people: 1, added: 1, corrections: 0 },
      scales: ['scale:ho', 'scale:n'],
    });
    // Per scale: Sam's two are N, Alex's added one is HO; the correction was to an N product.
    expect(leaderboard(db, 'scale:ho').rows).toEqual([{ name: 'Alex', added: 1, corrections: 0 }]);
    expect(leaderboard(db, 'scale:n').rows.map((r) => r.name)).toEqual(['Sam', 'Alex']);
    // A scale nobody has worked in is ignored: the page then shows every scale.
    expect(leaderboard(db, 'scale:nope')).toMatchObject({ scale: '', rows: [{ name: 'Sam' }, { name: 'Alex' }] });
    expect(leaderboard(db, 'scale:ho').scale).toBe('scale:ho');
    // A blocked contributor drops into the anonymous line.
    setKeyBlocked(db, sam, true, '', 'maint');
    expect(leaderboard(db).rows.map((r) => r.name)).toEqual(['Alex']);
    expect(leaderboard(db).anonymous).toMatchObject({ people: 2, added: 3 });
  });

  it('shows on the public pages, with names escaped, and never in the API', async () => {
    const db = openCatalog(':memory:');
    const sam = newKey(db, '<b>Sam</b>', true);
    const [id] = publish(db, sam, [{ kind: 'create', ref: 'a', facts: facts() }]);
    const app = createCatalogApp({
      db: () => db,
      refs,
      exportsDir: '/tmp/none',
      publicUrl: 'https://catalog.example',
      ratePerMinute: 1000,
      clientAddress: () => 'x',
    });
    const board = await (await app.request('/contributors')).text();
    expect(board).toContain('&lt;b&gt;Sam&lt;/b&gt;');
    expect(board).not.toContain('<b>Sam</b>');
    expect(await (await app.request('/contributors?scale=scale:n')).text()).toContain('Sam');
    const page = await (await app.request(`/products/${id}`)).text();
    expect(page).toMatch(/Added on .* by &lt;b&gt;Sam&lt;\/b&gt;/);
    const api = await (await app.request(`/api/v1/products/${id}`)).text();
    expect(api).not.toContain('Sam');
  });
});

describe('the maintainer giving a reserved name', () => {
  it('lets one key hold "RailTally", keeps it through later changes, and refuses everyone else', () => {
    const db = openCatalog(':memory:');
    const mine = newKey(db, 'Ben', true);
    const other = newKey(db, 'Sam', true);
    // Nobody can take it themselves.
    expect(changeCredit(db, mine, { displayName: 'RailTally' })).toMatchObject({ ok: false, code: 'reserved' });
    expect(assignPublicName(db, mine, 'RailTally', 'maint')).toEqual({ ok: true, name: 'RailTally' });
    expect(leaderboard(db).rows).toEqual([]);
    // Unchanged, it stays usable: turning credit off and on again, or saving the same name.
    expect(changeCredit(db, mine, { credit: false })).toMatchObject({ ok: true, credit: false });
    expect(changeCredit(db, mine, { credit: true, agreePublic: true })).toMatchObject({
      ok: true,
      displayName: 'RailTally',
    });
    expect(changeCredit(db, mine, { displayName: 'railtally' })).toMatchObject({ ok: true });
    // Another key still can't take it, by typing it or by being assigned it.
    expect(changeCredit(db, other, { displayName: 'RailTally' })).toMatchObject({ ok: false, code: 'reserved' });
    expect(assignPublicName(db, other, 'RailTally', 'maint')).toMatchObject({ ok: false, code: 'taken' });
    // Changing to another reserved name, or away, is not covered by the exception.
    expect(changeCredit(db, mine, { displayName: 'Admin' })).toMatchObject({ ok: false, code: 'reserved' });
    expect(changeCredit(db, mine, { displayName: 'Ben R' })).toMatchObject({ ok: true });
    expect(changeCredit(db, mine, { displayName: 'RailTally' })).toMatchObject({ ok: false, code: 'reserved' });
    const audit = db.prepare("SELECT action FROM audit_log WHERE action = 'submitter_key.assign_name'").all();
    expect(audit).toHaveLength(1);
  });

  it('never turns credit on: an anonymous key stays anonymous until its owner chooses (Codex review of 963312a)', () => {
    const db = openCatalog(':memory:');
    const key = newKey(db, 'Ben', false);
    expect(assignPublicName(db, key, 'RailTally', 'maint')).toMatchObject({ ok: true });
    const row = () =>
      db.prepare('SELECT credit_public_at AS at FROM submitter_keys WHERE id = ?').get(key) as { at: number | null };
    expect(row().at).toBeNull();
    // The owner then turns it on in Settings, which sends the name along every time.
    expect(changeCredit(db, key, { displayName: 'RailTally', credit: true, agreePublic: true })).toMatchObject({
      ok: true,
      credit: true,
    });
    expect(changeCredit(db, key, { displayName: 'RailTally', credit: false })).toMatchObject({ ok: true });
    expect(changeCredit(db, key, { displayName: 'RailTally', credit: true, agreePublic: true })).toMatchObject({
      ok: true,
      displayName: 'RailTally',
    });
  });

  it('still needs a usable name, an existing key that isn’t blocked, and clears a hidden mark', () => {
    const db = openCatalog(':memory:');
    const key = newKey(db, 'Ben', true);
    expect(assignPublicName(db, key, 'me@example.com', 'maint')).toMatchObject({ ok: false, code: 'link' });
    expect(assignPublicName(db, key, 'x', 'maint')).toMatchObject({ ok: false, code: 'short' });
    expect(assignPublicName(db, 'nobody', 'Admin', 'maint')).toMatchObject({ ok: false, code: 'missing' });
    setNameHidden(db, key, true, 'maint');
    expect(assignPublicName(db, key, 'Admin', 'maint')).toMatchObject({ ok: true });
    expect(leaderboard(db).rows).toEqual([]);
    const row = db.prepare('SELECT name_hidden_at, credit_public_at FROM submitter_keys').get() as {
      name_hidden_at: number | null;
      credit_public_at: number | null;
    };
    expect(row.name_hidden_at).toBeNull();
    expect(row.credit_public_at).toBeNull(); // assigning a name never turns credit on
    setKeyBlocked(db, key, true, '', 'maint');
    expect(assignPublicName(db, key, 'Support', 'maint')).toMatchObject({ ok: false, code: 'blocked' });
  });
});

describe('hiding a name', () => {
  it('shows the contributor as anonymous and stops them turning credit back on until allowed again', () => {
    const db = openCatalog(':memory:');
    const sam = newKey(db, 'Sam', true);
    publish(db, sam, [{ kind: 'create', ref: 'a', facts: facts() }]);
    expect(setNameHidden(db, sam, true, 'maint')).toBe(true);
    expect(leaderboard(db)).toMatchObject({ rows: [], anonymous: { people: 1, added: 1 } });
    expect(changeCredit(db, sam, { credit: true, agreePublic: true })).toMatchObject({ ok: false, code: 'hidden' });
    setNameHidden(db, sam, false, 'maint');
    expect(changeCredit(db, sam, { credit: true, agreePublic: true })).toMatchObject({ ok: true });
    expect(leaderboard(db).rows.map((r) => r.name)).toEqual(['Sam']);
    expect(setNameHidden(db, 'nobody', true, 'maint')).toBe(false);
  });
});

describe('catalog migration 10: crediting what is already published', () => {
  it('works out the creator from the approval made when the product was created, and the last correction', () => {
    const path = ':memory:';
    const db = new Database(path);
    db.pragma('foreign_keys = OFF');
    for (let v = 0; v < 9; v++) db.exec(MIGRATIONS[v] as string);
    db.pragma('user_version = 9');
    db.exec(`
      INSERT INTO submitter_keys (id, key_hash, display_name, agreed_cc0_at, created_at) VALUES ('k1','h1','Old',1,1),('k2','h2','Other',1,1);
      INSERT INTO products (id, category, manufacturer_key, catalog_number, catalog_number_norm, name, source, licence, status, created_at, updated_at, revision)
        VALUES ('p1','rolling_stock','mfr:atlas','1','1','x','community','CC0-1.0','published',1000,5000,3);
      INSERT INTO submission_batches (id, submitter_key_id, send_id, digest, result, created_at) VALUES ('b1','k1','s1','d','{}',1000),('b2','k2','s2','d','{}',1000);
      INSERT INTO submissions (id, batch_id, group_id, product_id, kind, manufacturer_key, catalog_number_norm, road_number_norm, data, submitter_key_id, status, reviewed_at, published_id, created_at)
        VALUES ('s1','b1','g1',NULL,'create','mfr:atlas','1','','{}','k1','approved',1000,'p1',1),
               ('s2','b2','g2',NULL,'create','mfr:atlas','1','','{}','k2','approved',3000,'p1',1),
               ('s3','b2','g3','p1','update','mfr:atlas','1','','{}','k2','approved',4000,'p1',1),
               ('s4','b2','g4','p2','update','mfr:atlas','2','','{}','k2','approved',4000,'p2',1);
      INSERT INTO products (id, category, manufacturer_key, catalog_number, catalog_number_norm, name, source, licence, status, created_at, updated_at, revision)
        VALUES ('p2','rolling_stock','mfr:atlas','2','2','y','manufacturer','CC0-1.0','published',1000,90000,3);
    `);
    db.pragma('foreign_keys = ON');
    db.exec(MIGRATIONS[9] as string);
    expect(
      db
        .prepare("SELECT created_by_key_id AS c, edited_at AS at, edited_by_key_id AS e FROM products WHERE id='p1'")
        .get(),
    ).toEqual({
      c: 'k1',
      at: 4000,
      e: 'k2',
    });
    // A correction followed by a staff edit: migration 10 credits the correction, 11 takes it back.
    expect(db.prepare("SELECT edited_by_key_id AS e FROM products WHERE id='p2'").get()).toEqual({ e: 'k2' });
    db.exec(MIGRATIONS[10] as string);
    expect(db.prepare("SELECT edited_at AS at, edited_by_key_id AS e FROM products WHERE id='p2'").get()).toEqual({
      at: null,
      e: null,
    });
    expect(db.prepare("SELECT edited_by_key_id AS e FROM products WHERE id='p1'").get()).toEqual({ e: 'k2' });
  });
});

describe('catalog migration 12 after either numbering of the photos migration', () => {
  const key = `INSERT INTO submitter_keys (id, key_hash, display_name, agreed_cc0_at, created_at) VALUES ('k2','h2','Other',1,1);`;
  const credited = (id: string, edited: number, updated: number) =>
    `INSERT INTO products (id, category, manufacturer_key, catalog_number, catalog_number_norm, name, source, licence, status, created_at, updated_at, revision, edited_at, edited_by_key_id)
       VALUES ('${id}','rolling_stock','mfr:atlas','${id}','${id}','y','manufacturer','CC0-1.0','published',1000,${updated},3,${edited},'k2');`;

  function at(version: number, path: string, extra: string) {
    const db = new Database(path);
    db.pragma('foreign_keys = OFF');
    for (let v = 0; v < version; v++) db.exec(MIGRATIONS[v] as string);
    db.exec(key + extra);
    db.pragma(`user_version = ${version}`);
    return db;
  }

  it('a catalog that ran the photos migration as its number 11 still gets the credit repair, and keeps its photos table', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'rt-mig-')), 'catalog.sqlite');
    // Numbers 1-10, then the photos table made the way the old number 11 made it (this migration's
    // table part), so the credit repair was skipped.
    const old = at(10, path, credited('p2', 4000, 90000));
    old.exec(MIGRATIONS[11] as string);
    old.exec(
      "INSERT INTO product_photos (id, product_id, submitter_key_id, send_id, sha256, width, height, bytes, thumb_bytes, status, created_at) VALUES ('ph','p2','k2','s','aa',1,1,1,1,'pending',1)",
    );
    old.pragma('user_version = 11');
    old.close();
    const db = openCatalog(path, { backupDir: null });
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    expect(db.prepare("SELECT edited_by_key_id AS e FROM products WHERE id='p2'").get()).toEqual({ e: null });
    expect(db.prepare('SELECT count(*) AS n FROM product_photos').get()).toEqual({ n: 1 });
    db.close();
  });

  it('a catalog that already ran the repair as number 11 keeps the editors it has since', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'rt-mig-')), 'catalog.sqlite');
    // A pack whose revision moved later: its person stays credited (the repair is not run again).
    const old = at(11, path, credited('p3', 4000, 90000));
    old.close();
    const db = openCatalog(path, { backupDir: null });
    expect(db.prepare("SELECT edited_by_key_id AS e FROM products WHERE id='p3'").get()).toEqual({ e: 'k2' });
    expect(db.prepare('SELECT count(*) AS n FROM product_photos').get()).toEqual({ n: 0 });
    db.close();
  });
});
