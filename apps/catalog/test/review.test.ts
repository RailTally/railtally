// Reviewing what RailTally installs sent (docs/community-catalog.md §6.4; D4 S2, 2026-12-12):
// decisions per group, corrections before approving, licences, waiting for list entries, the
// admin pages and Home Assistant's count.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCatalogApp } from '../src/app.ts';
import { createStaff } from '../src/auth.ts';
import { BUNDLED_SEED_DIR } from '../src/config.ts';
import { type CatalogDb, openCatalog } from '../src/db.ts';
import { withdrawProduct } from '../src/edit.ts';
import { getProduct, getPublicProduct } from '../src/products.ts';
import { loadReferences } from '../src/references.ts';
import {
  approveAsExisting,
  approveGroups,
  pendingCount,
  publishWaiting,
  rejectGroups,
  reviewBatch,
  reviewQueue,
  setKeyBlocked,
} from '../src/review.ts';
import {
  authenticateKey,
  createSubmitterKey,
  keyReference,
  submissionStatus,
  submitBatch,
} from '../src/submissions.ts';
import { applyUpload, planUpload } from '../src/upload.ts';

const refs = loadReferences(BUNDLED_SEED_DIR);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const csv = (rows: string[][]) => new TextEncoder().encode(rows.map((r) => r.join(',')).join('\n'));
const who = { id: 'staff-1', username: 'maint' };

/** A catalog with one Atlas hopper from Atlas (CC BY, credited) and a submit key. */
function catalog() {
  const db = openCatalog(':memory:');
  const head = ['category', 'catalog_number', 'name', 'scale', 'road_name', 'road_number'];
  applyUpload(
    db,
    refs,
    planUpload(db, refs, csv([head, ['rolling_stock', '50005840', 'Covered hopper', 'N', 'CN', '378211']]), {
      manufacturerKey: 'mfr:atlas',
      licence: 'CC-BY-4.0',
      credit: 'Data from Atlas',
      permission: 'Test',
      uploadedBy: 'tester',
      fileName: 'test.csv',
    }),
  );
  // The reviewer `who`: decisions point at a staff account.
  db.prepare(
    "INSERT INTO accounts (id, username, display_name, role, created_at) VALUES ('staff-1', 'reviewer', 'Reviewer', 'moderator', 0)",
  ).run();
  const hopper = (db.prepare("SELECT id FROM products WHERE catalog_number = '50005840'").get() as { id: string }).id;
  const made = createSubmitterKey(db, { displayName: 'Tester', agreeCc0: true });
  if (!made.ok) throw new Error(made.message);
  const key = authenticateKey(db, `Bearer ${made.key}`);
  if (!key) throw new Error('no key');
  return { db, hopper, key: key.id, secret: made.key };
}

let sends = 0;
const send = (db: CatalogDb, keyId: string, items: unknown[]) => {
  const r = submitBatch(db, refs, keyId, { sendId: `review-${String(++sends).padStart(6, '0')}`, items });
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
const groupsOf = (db: CatalogDb, batchId: string) => (reviewBatch(db, batchId)?.groups ?? []).map((g) => g.groupId);
const idOf = (r: ReturnType<typeof send>, ref: string) => {
  if (!r.ok) throw new Error('refused');
  return (r.items.find((i) => i.ref === ref) as { id: string }).id;
};

describe('the review queue', () => {
  it('lists sends oldest first, with their groups, and counts what waits', () => {
    const { db, key } = catalog();
    expect(pendingCount(db)).toEqual({ pending: 0, oldestAt: null });
    const a = send(db, key, [
      { kind: 'create', ref: 'p1', facts: facts({ catalogNumber: '1' }) },
      { kind: 'create', ref: 'p2', facts: facts({ catalogNumber: '2' }) },
    ]);
    send(db, key, [{ kind: 'create', ref: 'p3', facts: facts({ catalogNumber: '3' }) }]);
    const queue = reviewQueue(db);
    expect(queue.map((b) => b.groups.length)).toEqual([2, 1]);
    expect(queue[0]?.batchId).toBe(a.ok ? a.batchId : '');
    expect(queue[0]?.from.displayName).toBe('Tester');
    expect(pendingCount(db).pending).toBe(3);
  });
});

describe('approving', () => {
  it('publishes a new product as the community’s (CC0, no credit), with the reviewer’s corrections kept', () => {
    const { db, key } = catalog();
    const r = send(db, key, [
      {
        kind: 'create',
        ref: 'a',
        facts: facts({ identifiers: [{ kind: 'upc', value: '036000291452' }], release: { label: 'Run 1' } }),
      },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const sub = idOf(r, 'a');
    const done = approveGroups(
      db,
      refs,
      batchId,
      groupsOf(db, batchId),
      who,
      { [sub]: { values: { name: 'Cylindrical covered hopper', roadNumber: '1001' } } },
      'Name as on the box.',
    );
    expect(done).toEqual({ ok: true, decided: 1 });
    const [status] = submissionStatus(db, key, [sub]);
    expect(status?.status).toBe('approved');
    expect(status?.corrected).toEqual({
      name: { sent: 'Covered hopper', published: 'Cylindrical covered hopper' },
    });
    const product = getPublicProduct(db, status?.publishedId as string);
    if (!product || product === 'withdrawn') throw new Error('not published');
    expect(product).toMatchObject({
      source: 'community',
      licence: 'CC0-1.0',
      credit: null,
      name: 'Cylindrical covered hopper',
    });
    expect(product.identifiers).toEqual([{ kind: 'upc', value: '036000291452' }]);
    expect(product.releases[0]?.label).toBe('Run 1');
    expect(status?.published).toMatchObject({ id: product.id, licence: 'CC0-1.0' });
    expect(pendingCount(db).pending).toBe(0);
    // The decision is in the audit log; the key's count goes up.
    expect(db.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'review.approve_new'").get()).toEqual({
      n: 1,
    });
    expect(db.prepare('SELECT approved_count FROM submitter_keys').get()).toEqual({ approved_count: 1 });
  });

  it('applies a correction and keeps the product’s licence and credit (never relicensed)', () => {
    const { db, key, hopper } = catalog();
    const r = send(db, key, [
      { kind: 'update', ref: 'c', productId: hopper, baseRevision: 1, changes: { roadNumber: '378212' } },
    ]);
    const batchId = r.ok ? r.batchId : '';
    expect(approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '').ok).toBe(true);
    const p = getProduct(db, hopper);
    expect(p).toMatchObject({
      roadNumber: '378212',
      source: 'manufacturer',
      licence: 'CC-BY-4.0',
      credit: 'Data from Atlas',
      revision: 2,
    });
    const [status] = submissionStatus(db, key, [idOf(r, 'c')]);
    expect(status?.corrected).toEqual({});
    expect(status?.publishedRevision).toBe(2);
  });

  it('records what the reviewer changed on a correction, beside what was suggested', () => {
    const { db, key, hopper } = catalog();
    const r = send(db, key, [
      { kind: 'update', ref: 'c', productId: hopper, baseRevision: 1, changes: { paintScheme: 'Noodle' } },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const sub = idOf(r, 'c');
    expect(
      approveGroups(
        db,
        refs,
        batchId,
        groupsOf(db, batchId),
        who,
        { [sub]: { values: { paintScheme: 'Wet noodle' }, revision: 1 } },
        '',
      ).ok,
    ).toBe(true);
    expect(submissionStatus(db, key, [sub])[0]?.corrected).toEqual({
      paintScheme: { sent: 'Noodle', published: 'Wet noodle' },
    });
  });

  it('decides only the ticked groups, and a pack only with its pieces', () => {
    const { db, key } = catalog();
    const r = send(db, key, [
      { kind: 'create', ref: 'lone', facts: facts({ catalogNumber: 'L1' }) },
      { kind: 'create', ref: 'piece', facts: facts({ catalogNumber: 'P1' }) },
      {
        kind: 'create',
        ref: 'pack',
        facts: facts({ catalogNumber: 'K1', roadNumber: null, contents: [{ ref: 'piece', quantity: 2 }] }),
      },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const [pack, lone] = [idOf(r, 'pack'), idOf(r, 'lone')];
    const groupOfPack = (db.prepare('SELECT group_id FROM submissions WHERE id = ?').get(pack) as { group_id: string })
      .group_id;
    expect(approveGroups(db, refs, batchId, [groupOfPack], who, {}, '')).toEqual({ ok: true, decided: 2 });
    const packStatus = submissionStatus(db, key, [pack])[0];
    const made = getProduct(db, packStatus?.publishedId as string);
    expect(made?.contents).toMatchObject([{ quantity: 2 }]);
    // The lone product still waits.
    expect(submissionStatus(db, key, [lone])[0]?.status).toBe('pending');
    expect(reviewBatch(db, batchId)?.groups).toHaveLength(1);
  });

  it('refuses the whole decision when one product clashes, and changes nothing', () => {
    const { db, key } = catalog();
    const r = send(db, key, [
      { kind: 'create', ref: 'a', facts: facts({ catalogNumber: 'A1' }) },
      { kind: 'create', ref: 'b', facts: facts({ catalogNumber: 'B1' }) },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const done = approveGroups(
      db,
      refs,
      batchId,
      groupsOf(db, batchId),
      who,
      { [idOf(r, 'b')]: { values: { catalogNumber: '50005840', roadNumber: '378211' } } },
      '',
    );
    expect(done.ok).toBe(false);
    if (!done.ok) expect(done.problems.join(' ')).toMatch(/already has this catalog and road number/);
    expect(pendingCount(db).pending).toBe(2);
    expect(db.prepare("SELECT count(*) AS n FROM products WHERE source = 'community'").get()).toEqual({ n: 0 });
  });

  it('refuses a correction to a product withdrawn since', () => {
    const { db, key, hopper } = catalog();
    const r = send(db, key, [
      { kind: 'update', ref: 'c', productId: hopper, baseRevision: 1, changes: { roadNumber: '1' } },
    ]);
    db.prepare("UPDATE products SET status = 'withdrawn' WHERE id = ?").run(hopper);
    const batchId = r.ok ? r.batchId : '';
    const done = approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    expect(done.ok).toBe(false);
  });
});

describe('waiting for a list entry', () => {
  it('publishes a product with a made-up list entry as needs_reference, then for real once fixed', () => {
    const { db, key } = catalog();
    const r = send(db, key, [{ kind: 'create', ref: 'a', facts: facts({ roadNameKey: 'road:not-a-railroad' }) }]);
    const batchId = r.ok ? r.batchId : '';
    const sub = idOf(r, 'a');
    expect(approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '').ok).toBe(true);
    const row = db.prepare('SELECT published_id FROM submissions WHERE id = ?').get(sub) as { published_id: string };
    expect(getProduct(db, row.published_id)?.status).toBe('needs_reference');
    expect(getPublicProduct(db, row.published_id)).toBeNull();
    expect(submissionStatus(db, key, [sub])[0]?.waitingForListEntry).toBe(true);
    // The maintainer sets the entry (here: CN), then publishes it; the install is offered the change.
    db.prepare("UPDATE products SET road_name_key = 'road:cn' WHERE id = ?").run(row.published_id);
    expect(publishWaiting(db, row.published_id, 'maint').ok).toBe(true);
    const status = submissionStatus(db, key, [sub])[0];
    expect(status?.waitingForListEntry).toBe(false);
    expect(status?.publishedRevision).toBe(2);
    expect(status?.corrected).toEqual({ roadNameKey: { sent: null, published: 'road:cn' } });
    expect(publishWaiting(db, row.published_id, 'maint').ok).toBe(false);
  });

  it('the manufacturer’s upload publishes it once it gives every entry it waited for (S2 gap)', () => {
    const { db, key } = catalog();
    const r = send(db, key, [{ kind: 'create', ref: 'a', facts: facts({ roadNameKey: 'road:not-a-railroad' }) }]);
    const batchId = r.ok ? r.batchId : '';
    const sub = idOf(r, 'a');
    approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    const id = (db.prepare('SELECT published_id FROM submissions WHERE id = ?').get(sub) as { published_id: string })
      .published_id;
    const upload = (road: string) =>
      applyUpload(
        db,
        refs,
        planUpload(
          db,
          refs,
          csv([
            ['category', 'catalog_number', 'name', 'scale', 'road_name', 'road_number'],
            ['rolling_stock', '50009999', road ? 'Covered hopper CN' : 'Covered hopper 2-bay', 'N', road, '1001'],
          ]),
          {
            manufacturerKey: 'mfr:atlas',
            licence: 'CC-BY-4.0',
            credit: 'Data from Atlas',
            permission: 'Test',
            uploadedBy: 'tester',
            fileName: 'test.csv',
          },
        ),
      );
    // A file without the road name changes the product but it still waits.
    upload('');
    expect(getProduct(db, id)).toMatchObject({ status: 'needs_reference', name: 'Covered hopper 2-bay' });
    upload('CN');
    expect(getProduct(db, id)?.status).toBe('published');
    expect(getPublicProduct(db, id)).not.toBeNull();
    expect(submissionStatus(db, key, [sub])[0]?.waitingForListEntry).toBe(false);
  });

  it('the snapshot it publishes holds the contents the same upload gives (Codex adversarial review of 5315b80)', () => {
    const { db, key } = catalog();
    const r = send(db, key, [{ kind: 'create', ref: 'a', facts: facts({ roadNameKey: 'road:not-a-railroad' }) }]);
    const batchId = r.ok ? r.batchId : '';
    const sub = idOf(r, 'a');
    approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          ['category', 'catalog_number', 'name', 'scale', 'road_name', 'road_number', 'pieces_per_pack', 'contents'],
          ['rolling_stock', '50009999', 'Covered hopper set', 'N', 'CN', '1001', '2', '50001111 x2'],
          ['rolling_stock', '50001111', 'Covered hopper piece', 'N', 'CN', '', '1', ''],
        ]),
        {
          manufacturerKey: 'mfr:atlas',
          licence: 'CC-BY-4.0',
          credit: 'Data from Atlas',
          permission: 'Test',
          uploadedBy: 'tester',
          fileName: 'test.csv',
        },
      ),
    );
    const status = submissionStatus(db, key, [sub])[0] as unknown as {
      published: { contents: { catalogNumber: string; quantity: number }[] };
    };
    expect(status.published.contents.map((c) => [c.catalogNumber, c.quantity])).toEqual([['50001111', 2]]);
  });

  it('a pack in the same upload finds a piece that upload makes public (Codex review of be91a86)', () => {
    const { db, key } = catalog();
    const r = send(db, key, [
      { kind: 'create', ref: 'a', facts: facts({ catalogNumber: '50002222', roadNameKey: 'road:not-a-railroad' }) },
    ]);
    const batchId = r.ok ? r.batchId : '';
    approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          ['category', 'catalog_number', 'name', 'scale', 'road_name', 'road_number', 'pieces_per_pack', 'contents'],
          ['rolling_stock', '50003333', 'Hopper set', 'N', '', '', '2', '50002222 x2'],
          ['rolling_stock', '50002222', 'Covered hopper', 'N', 'CN', '1001', '1', ''],
        ]),
        {
          manufacturerKey: 'mfr:atlas',
          licence: 'CC-BY-4.0',
          credit: 'Data from Atlas',
          permission: 'Test',
          uploadedBy: 'tester',
          fileName: 'test.csv',
        },
      ),
    );
    const set = db.prepare("SELECT id FROM products WHERE catalog_number = '50003333'").get() as { id: string };
    expect(getProduct(db, set.id)?.contents.map((c) => [c.catalogNumber, c.quantity])).toEqual([['50002222', 2]]);
  });

  it('a pack whose piece becomes another product gets a new revision (Codex review of 645bf93)', () => {
    const { db, key } = catalog();
    const head = [
      'category',
      'catalog_number',
      'name',
      'scale',
      'road_name',
      'road_number',
      'pieces_per_pack',
      'contents',
    ];
    const opts = {
      manufacturerKey: 'mfr:atlas',
      licence: 'CC-BY-4.0' as const,
      credit: 'Data from Atlas',
      permission: 'Test',
      uploadedBy: 'tester',
      fileName: 'test.csv',
    };
    const packRow = ['rolling_stock', '50003333', 'Hopper set', 'N', '', '', '2', '50002222 x2'];
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([head, packRow, ['rolling_stock', '50002222', 'Covered hopper', 'N', 'CN', '1001', '1', '']]),
        opts,
      ),
    );
    const set = db.prepare("SELECT id, revision FROM products WHERE catalog_number = '50003333'").get() as {
      id: string;
      revision: number;
    };
    // An install sends the unnumbered variant with a road the lists don't have: it waits.
    const r = send(db, key, [
      {
        kind: 'create',
        ref: 'a',
        facts: facts({ catalogNumber: '50002222', roadNumber: null, roadNameKey: 'road:not-a-railroad' }),
      },
    ]);
    const batchId = r.ok ? r.batchId : '';
    approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    // The next file gives its road: it goes public, and the set's piece is now that product.
    const done = applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([head, packRow, ['rolling_stock', '50002222', 'Covered hopper', 'N', 'CN', '', '1', '']]),
        opts,
      ),
    );
    expect(getProduct(db, set.id)?.revision).toBe(set.revision + 1);
    // Counted as updated, with the piece it now holds (Codex review of 1a61ce3).
    expect(done).toMatchObject({ updated: 2, unchanged: 0 });
  });

  it('a pack made by an upload that also changes its piece starts at revision 1 (Codex review of 014f0eb)', () => {
    const { db, hopper } = catalog();
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          ['category', 'catalog_number', 'name', 'scale', 'road_name', 'road_number', 'pieces_per_pack', 'contents'],
          ['rolling_stock', '50004444', 'Hopper pair', 'N', '', '', '2', '50005840 x2'],
          ['rolling_stock', '50005840', 'Covered hopper, renamed', 'N', 'CN', '378211', '1', ''],
        ]),
        {
          manufacturerKey: 'mfr:atlas',
          licence: 'CC-BY-4.0',
          credit: 'Data from Atlas',
          permission: 'Test',
          uploadedBy: 'tester',
          fileName: 'test.csv',
        },
      ),
    );
    const pair = db.prepare("SELECT id FROM products WHERE catalog_number = '50004444'").get() as { id: string };
    expect(getProduct(db, pair.id)).toMatchObject({ revision: 1, contents: [{ productId: hopper, quantity: 2 }] });
  });

  it('a list entry picked by the reviewer publishes at once', () => {
    const { db, key } = catalog();
    const r = send(db, key, [{ kind: 'create', ref: 'a', facts: facts({ roadNameKey: 'road:not-a-railroad' }) }]);
    const batchId = r.ok ? r.batchId : '';
    const sub = idOf(r, 'a');
    expect(
      approveGroups(db, refs, batchId, groupsOf(db, batchId), who, { [sub]: { values: { roadNameKey: 'CN' } } }, '').ok,
    ).toBe(true);
    expect(submissionStatus(db, key, [sub])[0]?.publishedId).toBeTruthy();
  });
});

describe('suggested makers and pieces only sold in a set (the maintainer, 2026-12-12)', () => {
  it('a suggested manufacturer waits until the reviewer picks a listed one', () => {
    const { db, key } = catalog();
    const r = send(db, key, [
      {
        kind: 'create',
        ref: 'a',
        facts: facts({ manufacturerKey: '', catalogNumber: 'N601019' }),
        unlisted: [{ field: 'manufacturerKey', text: 'Jackson Railcar' }],
      },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const sub = idOf(r, 'a');
    expect(
      (db.prepare('SELECT manufacturer_key FROM submissions WHERE id = ?').get(sub) as { manufacturer_key: string })
        .manufacturer_key,
    ).toBe('new:jackson railcar');
    const refused = approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    expect(refused.ok ? [] : refused.problems.join(' ')).toMatch(
      /pick the manufacturer: they suggested “Jackson Railcar”/,
    );
    // Once listed, the reviewer types it (here an existing maker stands in for the new one).
    const ok = approveGroups(
      db,
      refs,
      batchId,
      groupsOf(db, batchId),
      who,
      { [sub]: { values: { manufacturerKey: 'mfr:atlas' } } },
      '',
    );
    expect(ok.ok).toBe(true);
    const status = submissionStatus(db, key, [sub])[0];
    expect((status?.published as { manufacturerKey?: string } | null)?.manufacturerKey).toBe('mfr:atlas');
    expect(status?.corrected).toHaveProperty('manufacturerKey');
  });

  it('a correction can suggest a new maker: the reviewer picks it, or the product keeps its own', () => {
    const { db, key, hopper } = catalog();
    const correction = (ref: string) => ({
      kind: 'update',
      ref,
      productId: hopper,
      baseRevision: 1,
      changes: { roadNumber: '378299' },
      unlisted: [{ field: 'manufacturerKey', text: 'Jackson Railcar' }],
    });
    const r = send(db, key, [correction('c')]);
    expect(r.ok).toBe(true);
    const batchId = r.ok ? r.batchId : '';
    const sub = idOf(r, 'c');
    const ok = approveGroups(
      db,
      refs,
      batchId,
      groupsOf(db, batchId),
      who,
      { [sub]: { values: { manufacturerKey: 'mfr:kato' }, revision: 1 } },
      '',
    );
    expect(ok.ok ? [] : ok.problems).toEqual([]);
    expect(getProduct(db, hopper)).toMatchObject({ manufacturerKey: 'mfr:kato', roadNumber: '378299' });

    // Not picked: approved with the rest, and the product keeps the maker it has.
    const again = send(db, key, [{ ...correction('d'), baseRevision: 2, changes: { roadNumber: '378300' } }]);
    const batch2 = again.ok ? again.batchId : '';
    expect(approveGroups(db, refs, batch2, groupsOf(db, batch2), who, {}, '').ok).toBe(true);
    expect(getProduct(db, hopper)).toMatchObject({ manufacturerKey: 'mfr:kato', roadNumber: '378300' });

    // Not picked, with a line of another maker: refused, never published as a mismatch.
    const line = send(db, key, [
      { ...correction('e'), baseRevision: 3, changes: { productLineKey: 'line:atlas-master' } },
    ]);
    expect(line.ok).toBe(true);
    const batch3 = line.ok ? line.batchId : '';
    const refused = approveGroups(db, refs, batch3, groupsOf(db, batch3), who, {}, '');
    expect(refused.ok ? [] : refused.problems.join(' ')).toMatch(/belongs to another manufacturer/);
    expect(getProduct(db, hopper)?.productLineKey ?? null).toBeNull();
  });

  it('publishes a set whose pieces have no numbers of their own, two of them alike', () => {
    const { db, key } = catalog();
    const piece = (ref: string, roadNumber: string | null) => ({
      kind: 'create',
      ref,
      facts: facts({ catalogNumber: '', inSetOnly: true, name: 'Coach', roadNumber }),
    });
    const r = send(db, key, [
      piece('c1', null),
      piece('c2', null),
      {
        kind: 'create',
        ref: 'set',
        facts: facts({
          catalogNumber: '10764',
          name: '5-car set',
          roadNumber: null,
          contents: [
            { ref: 'c1', quantity: 2 },
            { ref: 'c2', quantity: 1 },
          ],
        }),
      },
    ]);
    const batchId = r.ok ? r.batchId : '';
    expect(approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '').ok).toBe(true);
    const published = submissionStatus(db, key, [idOf(r, 'c1'), idOf(r, 'c2')]).map((x) => x.publishedId as string);
    const products = published.map((id) => getProduct(db, id));
    expect(products.map((p) => [p?.catalogNumber, p?.inSetOnly])).toEqual([
      ['', true],
      ['', true],
    ]);

    // A correction to such a piece is stored and approved (Antigravity review Q1: it failed the
    // submissions table's non-empty number check), and two of them wait side by side.
    const fix = send(db, key, [
      { kind: 'update', ref: 'n1', productId: published[0], baseRevision: 1, changes: { name: 'Dining car' } },
      { kind: 'update', ref: 'n2', productId: published[1], baseRevision: 1, changes: { name: 'Sleeper' } },
    ]);
    const fixBatch = fix.ok ? fix.batchId : '';
    expect(approveGroups(db, refs, fixBatch, groupsOf(db, fixBatch), who, {}, '').ok).toBe(true);
    expect(published.map((id) => getProduct(db, id)?.name)).toEqual(['Dining car', 'Sleeper']);
  });
});

describe('rejecting and duplicates', () => {
  it('rejects with a note, which goes back to the install', () => {
    const { db, key } = catalog();
    const r = send(db, key, [{ kind: 'create', ref: 'a', facts: facts() }]);
    const batchId = r.ok ? r.batchId : '';
    expect(rejectGroups(db, batchId, groupsOf(db, batchId), who, '  ').ok).toBe(false);
    expect(rejectGroups(db, batchId, groupsOf(db, batchId), who, 'A repaint, not as sold.').ok).toBe(true);
    const [status] = submissionStatus(db, key, [idOf(r, 'a')]);
    expect(status).toMatchObject({ status: 'rejected', reviewNote: 'A repaint, not as sold.' });
    expect(db.prepare('SELECT rejected_count FROM submitter_keys').get()).toEqual({ rejected_count: 1 });
  });

  it('approves a duplicate as the product the catalog has, changing nothing on it', () => {
    const { db, key, hopper } = catalog();
    const r = send(db, key, [
      { kind: 'create', ref: 'a', facts: facts({ catalogNumber: '050005840', roadNumber: '378211' }) },
    ]);
    const sub = idOf(r, 'a');
    expect(approveAsExisting(db, sub, 'nope', who, '').ok).toBe(false);
    expect(approveAsExisting(db, sub, hopper, who, '').ok).toBe(true);
    const [status] = submissionStatus(db, key, [sub]);
    expect(status).toMatchObject({ status: 'approved', publishedId: hopper, publishedRevision: 1 });
    expect(status?.corrected).toMatchObject({ catalogNumber: { sent: '050005840', published: '50005840' } });
    expect(getProduct(db, hopper)).toMatchObject({ revision: 1, licence: 'CC-BY-4.0' });
  });
});

// --- The admin pages and Home Assistant's count ----------------------------------------------------

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'rt-catalog-review-'));
  dirs.push(dataDir);
  const c = catalog();
  const password = await createStaff(c.db, { username: 'Maint', displayName: 'Maintainer' });
  const modPassword = await createStaff(c.db, { username: 'Mod', role: 'moderator' });
  const app = createCatalogApp({
    db: () => c.db,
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

describe('the Review pages', () => {
  it('shows the queue and a send, and approves from the form with corrections', async () => {
    const { db, app, key, mod } = await setup();
    const r = send(db, key, [{ kind: 'create', ref: 'a', facts: facts({ name: '<b>Hopper</b>' }) }]);
    const batchId = r.ok ? r.batchId : '';
    const sub = idOf(r, 'a');
    const queue = await (await app.request('/admin/review', { headers: { cookie: mod } })).text();
    expect(queue).toContain('Review (1)');
    expect(queue).toContain(`/admin/review/${batchId}`);
    const page = await (await app.request(`/admin/review/${batchId}`, { headers: { cookie: mod } })).text();
    expect(page).toContain('&lt;b&gt;Hopper&lt;/b&gt;');
    expect(page).not.toContain('<b>Hopper</b>');
    const group = /name="g:([^"]+)"/.exec(page)?.[1] as string;
    const res = await app.request(`/admin/review/${batchId}`, {
      method: 'POST',
      headers: { cookie: mod },
      body: new URLSearchParams({
        csrf: csrfOf(page),
        [`g:${group}`]: 'on',
        [`e:${sub}:name`]: 'Hopper',
        [`e:${sub}:roadNameKey`]: 'CN',
        decision: 'approve',
      }),
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/admin/review?msg=decided');
    const [status] = submissionStatus(db, key, [sub]);
    expect(status?.corrected).toEqual({ name: { sent: '<b>Hopper</b>', published: 'Hopper' } });
  });

  it('shows the problems and decides nothing when a decision fails', async () => {
    const { db, app, key, mod } = await setup();
    const r = send(db, key, [{ kind: 'create', ref: 'a', facts: facts() }]);
    const batchId = r.ok ? r.batchId : '';
    const page = await (await app.request(`/admin/review/${batchId}`, { headers: { cookie: mod } })).text();
    const group = /name="g:([^"]+)"/.exec(page)?.[1] as string;
    const res = await app.request(`/admin/review/${batchId}`, {
      method: 'POST',
      headers: { cookie: mod },
      body: new URLSearchParams({ csrf: csrfOf(page), [`g:${group}`]: 'on', decision: 'reject', note: '' }),
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Say why');
    expect(pendingCount(db).pending).toBe(1);
  });

  it('lets only the maintainer block a key, and a blocked key can’t send', async () => {
    const { db, app, key, secret, maint, mod } = await setup();
    const r = send(db, key, [{ kind: 'create', ref: 'a', facts: facts() }]);
    const batchId = r.ok ? r.batchId : '';
    const modPage = await (await app.request(`/admin/review/${batchId}`, { headers: { cookie: mod } })).text();
    expect(modPage).not.toContain('Block this key');
    const denied = await app.request(`/admin/senders/${key}/block`, {
      method: 'POST',
      headers: { cookie: mod },
      body: new URLSearchParams({ csrf: csrfOf(modPage), blocked: 'on' }),
    });
    expect(denied.status).toBe(403);
    const page = await (await app.request(`/admin/review/${batchId}`, { headers: { cookie: maint } })).text();
    expect(page).toContain('Block this key');
    const res = await app.request(`/admin/senders/${key}/block`, {
      method: 'POST',
      headers: { cookie: maint },
      body: new URLSearchParams({ csrf: csrfOf(page), blocked: 'on', note: 'Spam', back: 'https://evil.test/' }),
    });
    expect(res.headers.get('location')).toBe('/admin/review?msg=blocked');
    expect(authenticateKey(db, `Bearer ${secret}`)?.blocked).toBe(true);
  });
});

describe('giving a contributor a public name (the maintainer, 2026-12-19)', () => {
  it('is the maintainer’s alone, and sets a reserved name on the key', async () => {
    const { db, app, key, maint, mod } = await setup();
    const list = await (await app.request('/admin/senders?show=all', { headers: { cookie: maint } })).text();
    expect(list).toContain('Set public name');
    const form = (name: string) => new URLSearchParams({ csrf: csrfOf(list), name, back: '/admin/senders?show=all' });
    const denied = await app.request(`/admin/senders/${key}/set-name`, {
      method: 'POST',
      headers: { cookie: mod },
      body: form('RailTally'),
    });
    expect(denied.status).toBe(403);
    const bad = await app.request(`/admin/senders/${key}/set-name`, {
      method: 'POST',
      headers: { cookie: maint },
      body: form('me@example.com'),
    });
    expect(bad.headers.get('location')).toBe('/admin/senders?show=all&msg=nameBad');
    const done = await app.request(`/admin/senders/${key}/set-name`, {
      method: 'POST',
      headers: { cookie: maint },
      body: form('RailTally'),
    });
    expect(done.headers.get('location')).toBe('/admin/senders?show=all&msg=nameSet');
    expect(db.prepare('SELECT display_name, credit_public_at FROM submitter_keys WHERE id = ?').get(key)).toMatchObject(
      {
        display_name: 'RailTally',
      },
    );
  });
});

describe('fixes from the Codex adversarial review of 5814c27', () => {
  it('refuses a correction approved from a form older than the product, keeping the newer facts', async () => {
    const { db, app, key, hopper, mod } = await setup();
    const r = send(db, key, [
      { kind: 'update', ref: 'c', productId: hopper, baseRevision: 1, changes: { roadNumber: '378212' } },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const page = await (await app.request(`/admin/review/${batchId}`, { headers: { cookie: mod } })).text();
    // Someone renames the product while the form is open.
    db.prepare("UPDATE products SET name = 'Renamed', revision = 2 WHERE id = ?").run(hopper);
    const form = new URLSearchParams({ csrf: csrfOf(page), decision: 'approve' });
    for (const m of page.matchAll(/name="((?:g|e|rev):[^"]+)"(?: value="([^"]*)")?/g))
      form.set(m[1] as string, m[1]?.startsWith('g:') ? 'on' : (m[2] ?? ''));
    // A select's value isn't in a value attribute: keep the category as it is.
    form.set(`e:${idOf(r, 'c')}:category`, 'rolling_stock');
    const res = await app.request(`/admin/review/${batchId}`, { method: 'POST', headers: { cookie: mod }, body: form });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('changed while you were reviewing');
    expect(getProduct(db, hopper)).toMatchObject({ name: 'Renamed', roadNumber: '378211' });
  });

  it('approves as an existing product with the fields the page sends', async () => {
    const { db, app, key, hopper, mod } = await setup();
    const r = send(db, key, [
      { kind: 'create', ref: 'a', facts: facts({ catalogNumber: '050005840', roadNumber: '378211' }) },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const sub = idOf(r, 'a');
    const page = await (await app.request(`/admin/review/${batchId}`, { headers: { cookie: mod } })).text();
    expect(page).toContain(`name="same:${sub}" value="${hopper}"`);
    const other = send(db, key, [{ kind: 'create', ref: 'b', facts: facts({ catalogNumber: 'X1' }) }]);
    // Another send's submission isn't decided from this page.
    const wrong = await app.request(`/admin/review/${batchId}/same`, {
      method: 'POST',
      headers: { cookie: mod },
      body: new URLSearchParams({
        csrf: csrfOf(page),
        submission: idOf(other, 'b'),
        [`same:${idOf(other, 'b')}`]: hopper,
      }),
    });
    expect(wrong.status).toBe(400);
    const res = await app.request(`/admin/review/${batchId}/same`, {
      method: 'POST',
      headers: { cookie: mod },
      body: new URLSearchParams({ csrf: csrfOf(page), submission: sub, [`same:${sub}`]: hopper }),
    });
    expect(res.status).toBe(303);
    expect(submissionStatus(db, key, [sub])[0]).toMatchObject({ status: 'approved', publishedId: hopper });
  });

  it('Leave it out wins over a value typed in the same field (Codex review of acffae4)', () => {
    const { db, key, hopper } = catalog();
    const r = send(db, key, [
      { kind: 'create', ref: 'a', facts: facts({ roadNameKey: 'road:not-a-railroad' }) },
      {
        kind: 'update',
        ref: 'c',
        productId: hopper,
        baseRevision: 1,
        changes: { roadNumber: '378212', roadNameKey: 'road:not-a-railroad' },
      },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const [a, c] = [idOf(r, 'a'), idOf(r, 'c')];
    expect(
      approveGroups(
        db,
        refs,
        batchId,
        groupsOf(db, batchId),
        who,
        {
          [a]: { values: { roadNameKey: 'CN' }, leaveOut: ['roadNameKey'] },
          [c]: { values: { roadNameKey: 'BNSF' }, leaveOut: ['roadNameKey'], revision: 1 },
        },
        '',
      ).ok,
    ).toBe(true);
    const made = submissionStatus(db, key, [a])[0]?.publishedId as string;
    expect(getProduct(db, made)?.roadNameKey).toBeNull();
    // The correction keeps the product's own road name.
    expect(getProduct(db, hopper)).toMatchObject({ roadNameKey: 'road:cn', roadNumber: '378212' });
  });

  it('approves a pack once a made-up list entry is left out', () => {
    const { db, key } = catalog();
    const r = send(db, key, [
      { kind: 'create', ref: 'piece', facts: facts({ catalogNumber: 'P1', roadNameKey: 'road:not-a-railroad' }) },
      {
        kind: 'create',
        ref: 'pack',
        facts: facts({ catalogNumber: 'K1', roadNumber: null, contents: [{ ref: 'piece', quantity: 2 }] }),
      },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const piece = idOf(r, 'piece');
    const stuck = approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    expect(stuck.ok).toBe(false);
    if (!stuck.ok) expect(stuck.problems.join(' ')).toMatch(/Leave it out/);
    expect(
      approveGroups(db, refs, batchId, groupsOf(db, batchId), who, { [piece]: { leaveOut: ['roadNameKey'] } }, '').ok,
    ).toBe(true);
    const status = submissionStatus(db, key, [piece])[0];
    expect(status?.waitingForListEntry).toBe(false);
    expect(getProduct(db, status?.publishedId as string)).toMatchObject({ status: 'published', roadNameKey: null });
  });
});

describe('Home Assistant’s count', () => {
  it('answers only to a live pending:read token, with the count and nothing else', async () => {
    const { db, app, key, maint, mod } = await setup();
    send(db, key, [{ kind: 'create', ref: 'a', facts: facts() }]);
    expect((await app.request('/admin/api/pending')).status).toBe(401);
    expect(
      (await app.request('/admin/api/pending', { headers: { authorization: 'Bearer rta_notarealtokennotarealtoken' } }))
        .status,
    ).toBe(401);

    // Only the maintainer makes tokens.
    const modAccount = await (await app.request('/admin/password', { headers: { cookie: mod } })).text();
    expect(modAccount).not.toContain('Tokens for programs');
    const modTry = await app.request('/admin/tokens', {
      method: 'POST',
      headers: { cookie: mod },
      body: new URLSearchParams({ csrf: csrfOf(modAccount), name: 'HA' }),
    });
    expect(modTry.status).toBe(403);

    const account = await (await app.request('/admin/password', { headers: { cookie: maint } })).text();
    const made = await (
      await app.request('/admin/tokens', {
        method: 'POST',
        headers: { cookie: maint },
        body: new URLSearchParams({ csrf: csrfOf(account), name: 'Home Assistant' }),
      })
    ).text();
    const token = /<code>(rta_[A-Za-z0-9_-]+)<\/code>/.exec(made)?.[1] as string;
    expect(token).toBeTruthy();
    // Only its hash is stored.
    expect(JSON.stringify(db.prepare('SELECT * FROM api_tokens').all())).not.toContain(token);

    const res = await app.request('/admin/api/pending', { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { pending: number; oldestAt: number | null };
    expect(Object.keys(body).sort()).toEqual(['oldestAt', 'pending']);
    expect(body.pending).toBe(1);
    // The token opens nothing else.
    expect(
      (await app.request('/admin/review', { headers: { authorization: `Bearer ${token}` } })).headers.get('location'),
    ).toBe('/admin/login');

    const tokenId = (db.prepare('SELECT id FROM api_tokens').get() as { id: string }).id;
    await app.request(`/admin/tokens/${tokenId}/revoke`, {
      method: 'POST',
      headers: { cookie: maint },
      body: new URLSearchParams({ csrf: csrfOf(account) }),
    });
    expect((await app.request('/admin/api/pending', { headers: { authorization: `Bearer ${token}` } })).status).toBe(
      401,
    );
  });
});

describe('blocked installs and their reference', () => {
  it('answers a blocked key with its reference, an unknown key with 401, a good key with 200', async () => {
    const { db, app, key, secret } = await setup();
    const me = (bearer: string) =>
      app.request('/api/v1/submitter-keys/me', { headers: { authorization: `Bearer ${bearer}` } });
    const ok = await me(secret);
    expect(ok.status).toBe(200);
    // An answer about one key must never sit in a shared cache (Antigravity review K4).
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(await ok.json()).toEqual({
      displayName: 'Tester',
      reference: keyReference(key),
      credit: false,
      decided: false,
      hidden: false,
    });
    expect((await me('rtk_unknownunknownunknownunknown')).status).toBe(401);
    setKeyBlocked(db, key, true, 'Spam', 'maint');
    const blocked = await me(secret);
    expect(blocked.status).toBe(403);
    const body = (await blocked.json()) as { error: string; reference: string };
    expect(body).toMatchObject({ error: 'blocked', reference: keyReference(key) });
    // The reference is never the key: nobody can send with it.
    expect(body.reference).toMatch(/^RTK-[0-9A-F]{8}$/);
    expect(secret).not.toContain(body.reference.slice(4).toLowerCase());
  });

  it('lists blocked keys for the maintainer only, finds one by reference and unblocks it', async () => {
    const { db, app, key, secret, maint, mod } = await setup();
    expect((await app.request('/admin/senders', { headers: { cookie: mod } })).status).toBe(403);
    const empty = await (await app.request('/admin/senders', { headers: { cookie: maint } })).text();
    expect(empty).toContain('No blocked keys.');
    setKeyBlocked(db, key, true, 'Spam', 'maint');
    const ref = keyReference(key);
    const list = await (await app.request('/admin/senders', { headers: { cookie: maint } })).text();
    expect(list).toContain(ref);
    expect(list).toContain('Spam');
    // Found with or without the prefix, any case.
    const found = await (
      await app.request(`/admin/senders?ref=${ref.slice(4).toLowerCase()}`, { headers: { cookie: maint } })
    ).text();
    expect(found).toContain(ref);
    const none = await (await app.request('/admin/senders?ref=RTK-00000000', { headers: { cookie: maint } })).text();
    expect(none).toContain('No key has that reference.');
    const res = await app.request(`/admin/senders/${key}/block`, {
      method: 'POST',
      headers: { cookie: maint },
      body: new URLSearchParams({ csrf: csrfOf(found), back: '/admin/senders' }),
    });
    expect(res.headers.get('location')).toBe('/admin/senders?msg=unblocked');
    expect(authenticateKey(db, `Bearer ${secret}`)?.blocked).toBe(false);
  });

  it('lists every contributor, a page at a time, and blocks one with nothing waiting (the maintainer, 2026-12-13)', async () => {
    const { db, app, key, secret, maint, mod } = await setup();
    expect((await app.request('/admin/senders?show=all', { headers: { cookie: mod } })).status).toBe(403);
    // 55 more keys, newer than the test's own: two pages, newest first.
    for (let i = 0; i < 55; i++) createSubmitterKey(db, { displayName: `Modeller ${i}_x`, agreeCc0: true });
    const first = await (await app.request('/admin/senders?show=all', { headers: { cookie: maint } })).text();
    expect(first.match(/<tr><td><code>/g)?.length).toBe(50);
    expect(first).not.toContain(keyReference(key));
    expect(first).not.toContain('Back to the newest');
    const older = /href="(\/admin\/senders\?show=all&amp;after=[^"]+)">Older/.exec(first)?.[1]?.replace(/&amp;/g, '&');
    expect(older).toBeDefined();
    // The oldest key sends meanwhile: it stays on its page, never slips past (Codex review of 7a56eb3).
    db.prepare('UPDATE submitter_keys SET last_used_at = ? WHERE id = ?').run(Date.now() + 60_000, key);
    const second = await (await app.request(older ?? '', { headers: { cookie: maint } })).text();
    expect(second.match(/<tr><td><code>/g)?.length).toBe(6);
    expect(second).toContain(keyReference(key));
    expect(second).toContain('Back to the newest');
    expect(second).not.toContain('Older →');
    // A name search, with LIKE's wildcards taken as typed.
    const found = await (
      await app.request('/admin/senders?show=all&q=Modeller%2012_', { headers: { cookie: maint } })
    ).text();
    expect(found.match(/<tr><td><code>/g)?.length).toBe(1);
    const literal = await (await app.request('/admin/senders?show=all&q=%25', { headers: { cookie: maint } })).text();
    expect(literal).toContain('No contributor has that name.');

    // Block the test's key from the list: back to the same view.
    const res = await app.request(`/admin/senders/${key}/block`, {
      method: 'POST',
      headers: { cookie: maint },
      body: new URLSearchParams({
        csrf: csrfOf(first),
        blocked: 'on',
        note: 'Spam',
        back: older ?? '',
      }),
    });
    expect(res.headers.get('location')).toBe(`${older}&msg=blocked`);
    expect(authenticateKey(db, `Bearer ${secret}`)?.blocked).toBe(true);
    // Anywhere else is not a place to go back to.
    const elsewhere = await app.request(`/admin/senders/${key}/block`, {
      method: 'POST',
      headers: { cookie: maint },
      body: new URLSearchParams({ csrf: csrfOf(first), back: '/admin/senders?show=all&next=//evil.test' }),
    });
    expect(elsewhere.headers.get('location')).toBe('/admin/review?msg=unblocked');
  });
});

describe('fixes from the Antigravity review of A4-A8', () => {
  it('refuses two corrections moving onto the same new number in one decision (K3), with no 500', () => {
    const { db, key, hopper } = catalog();
    const other = send(db, key, [{ kind: 'create', ref: 'o', facts: facts({ catalogNumber: '50005841' }) }]);
    const otherBatch = other.ok ? other.batchId : '';
    expect(approveGroups(db, refs, otherBatch, groupsOf(db, otherBatch), who, {}, '').ok).toBe(true);
    const second = submissionStatus(db, key, [idOf(other, 'o')])[0]?.publishedId as string;
    const r = send(db, key, [
      {
        kind: 'update',
        ref: 'a',
        productId: hopper,
        baseRevision: 1,
        changes: { catalogNumber: 'X1', roadNumber: '7' },
      },
      {
        kind: 'update',
        ref: 'b',
        productId: second,
        baseRevision: 1,
        changes: { catalogNumber: 'X1', roadNumber: '7' },
      },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const done = approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    expect(done.ok ? [] : done.problems.join(' ')).toMatch(/same catalog and road number/);
    expect(getProduct(db, hopper)?.catalogNumber).toBe('50005840');
  });

  it('refuses a new product and a correction taking the same number in one decision (K3)', () => {
    const { db, key, hopper } = catalog();
    const r = send(db, key, [
      { kind: 'create', ref: 'n', facts: facts({ catalogNumber: 'Y1', roadNumber: '5' }) },
      {
        kind: 'update',
        ref: 'c',
        productId: hopper,
        baseRevision: 1,
        changes: { catalogNumber: 'Y1', roadNumber: '5' },
      },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const done = approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    expect(done.ok).toBe(false);
    expect(db.prepare("SELECT count(*) AS n FROM products WHERE source = 'community'").get()).toEqual({ n: 0 });
  });

  it('never keeps a product line of the old maker when the line is left out (K7)', () => {
    const { db, key, hopper } = catalog();
    db.prepare("UPDATE products SET product_line_key = 'line:atlas-master' WHERE id = ?").run(hopper);
    const r = send(db, key, [
      {
        kind: 'update',
        ref: 'c',
        productId: hopper,
        baseRevision: 1,
        changes: { manufacturerKey: 'mfr:kato', productLineKey: null },
      },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const sub = idOf(r, 'c');
    const done = approveGroups(
      db,
      refs,
      batchId,
      groupsOf(db, batchId),
      who,
      { [sub]: { leaveOut: ['productLineKey'] } },
      '',
    );
    expect(done.ok ? [] : done.problems.join(' ')).toMatch(/belongs to another manufacturer/);
    expect(getProduct(db, hopper)?.manufacturerKey).toBe('mfr:atlas');
  });

  it('refuses a reviewer’s edit longer than RailTally accepts (K8)', () => {
    const { db, key } = catalog();
    const r = send(db, key, [{ kind: 'create', ref: 'n', facts: facts({ catalogNumber: 'Z1' }) }]);
    const batchId = r.ok ? r.batchId : '';
    const sub = idOf(r, 'n');
    for (const [field, max] of [
      ['name', 200],
      ['catalogNumber', 80],
      ['roadNumber', 40],
      ['paintScheme', 120],
    ] as const) {
      const done = approveGroups(
        db,
        refs,
        batchId,
        groupsOf(db, batchId),
        who,
        { [sub]: { values: { [field]: 'x'.repeat(max + 1) } } },
        '',
      );
      expect(done.ok ? [] : done.problems.join(' ')).toMatch(new RegExp(`${field} is too long`));
    }
    expect(pendingCount(db).pending).toBe(1);
  });

  it('a reviewer can’t make a track pack RailTally refuses, new or corrected (K6)', () => {
    const { db, key } = catalog();
    const track = (extra: Record<string, unknown>) =>
      facts({ category: 'track', manufacturerKey: 'mfr:kato', roadNameKey: null, roadNumber: null, ...extra });
    const r = send(db, key, [
      { kind: 'create', ref: 'piece', facts: track({ catalogNumber: '20-000', name: 'Straight' }) },
      {
        kind: 'create',
        ref: 'pack',
        facts: track({ catalogNumber: '20-091', contents: [{ ref: 'piece', quantity: 4 }] }),
      },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const [pack, piece] = [idOf(r, 'pack'), idOf(r, 'piece')];
    const refused = approveGroups(
      db,
      refs,
      batchId,
      groupsOf(db, batchId),
      who,
      { [pack]: { values: { piecesPerPack: '4' } } },
      '',
    );
    expect(refused.ok ? [] : refused.problems.join(' ')).toMatch(/1 piece per pack/);
    expect(approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '').ok).toBe(true);
    const pieceId = submissionStatus(db, key, [piece])[0]?.publishedId as string;
    const packId = submissionStatus(db, key, [pack])[0]?.publishedId as string;
    const c = send(db, key, [
      { kind: 'update', ref: 'a', productId: pieceId, baseRevision: 1, changes: { category: 'locomotive' } },
      { kind: 'update', ref: 'b', productId: packId, baseRevision: 1, changes: { piecesPerPack: 4 } },
    ]);
    const batch2 = c.ok ? c.batchId : '';
    expect(groupsOf(db, batch2)).toHaveLength(2);
    for (const g of groupsOf(db, batch2)) {
      const done = approveGroups(db, refs, batch2, [g], who, {}, '');
      expect(done.ok ? [] : done.problems.join(' ')).toMatch(/stays track|1 piece per pack/);
    }
    expect(getProduct(db, pieceId)?.category).toBe('track');
    expect(getProduct(db, packId)?.piecesPerPack).toBe(1);
  });

  it('refuses a pack whose piece became a pack while it waited (K1)', () => {
    const { db, key, hopper } = catalog();
    const r = send(db, key, [
      { kind: 'create', ref: 'set', facts: facts({ catalogNumber: 'SET-1', contents: [{ productId: hopper }] }) },
      { kind: 'create', ref: 'other', facts: facts({ catalogNumber: 'O-1' }) },
    ]);
    const batchId = r.ok ? r.batchId : '';
    expect(approveGroups(db, refs, batchId, [groupsOf(db, batchId)[1] as string], who, {}, '').ok).toBe(true);
    const other = submissionStatus(db, key, [idOf(r, 'other')])[0]?.publishedId as string;
    db.prepare("INSERT INTO product_contents (id, parent_id, child_id, quantity) VALUES ('legacy', ?, ?, 1)").run(
      hopper,
      other,
    );
    const done = approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    expect(done.ok ? [] : done.problems.join(' ')).toMatch(/can't hold another pack or set/);
  });

  it('refuses a new track pack and a correction moving its piece out of track, approved together (F2)', () => {
    const { db, key } = catalog();
    const track = (extra: Record<string, unknown>) =>
      facts({ category: 'track', manufacturerKey: 'mfr:kato', roadNameKey: null, roadNumber: null, ...extra });
    const first = send(db, key, [{ kind: 'create', ref: 'piece', facts: track({ catalogNumber: '20-000' }) }]);
    const firstBatch = first.ok ? first.batchId : '';
    expect(approveGroups(db, refs, firstBatch, groupsOf(db, firstBatch), who, {}, '').ok).toBe(true);
    const piece = submissionStatus(db, key, [idOf(first, 'piece')])[0]?.publishedId as string;
    const r = send(db, key, [
      {
        kind: 'create',
        ref: 'pack',
        facts: track({ catalogNumber: '20-091', contents: [{ productId: piece, quantity: 4 }] }),
      },
      { kind: 'update', ref: 'c', productId: piece, baseRevision: 1, changes: { category: 'accessory' } },
    ]);
    const batchId = r.ok ? r.batchId : '';
    expect(groupsOf(db, batchId)).toHaveLength(2);
    const together = approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    expect(together.ok ? [] : together.problems.join(' ')).toMatch(/moves a piece out of track/);
    expect(getProduct(db, piece)?.category).toBe('track');
    expect(pendingCount(db).pending).toBe(2);
  });

  it('follows a piece replaced since it was sent when checking a correction approved with it (G1)', () => {
    const { db, key } = catalog();
    const track = (extra: Record<string, unknown>) =>
      facts({ category: 'track', manufacturerKey: 'mfr:kato', roadNameKey: null, roadNumber: null, ...extra });
    const first = send(db, key, [
      { kind: 'create', ref: 'a', facts: track({ catalogNumber: '20-000' }) },
      { kind: 'create', ref: 'b', facts: track({ catalogNumber: '20-001' }) },
    ]);
    const firstBatch = first.ok ? first.batchId : '';
    expect(approveGroups(db, refs, firstBatch, groupsOf(db, firstBatch), who, {}, '').ok).toBe(true);
    const [a, b] = submissionStatus(db, key, [idOf(first, 'a'), idOf(first, 'b')]).map((x) => x.publishedId as string);
    const r = send(db, key, [
      {
        kind: 'create',
        ref: 'pack',
        facts: track({ catalogNumber: '20-091', contents: [{ productId: a, quantity: 4 }] }),
      },
      { kind: 'update', ref: 'c', productId: b, baseRevision: 1, changes: { category: 'accessory' } },
    ]);
    expect(withdrawProduct(db, a as string, b as string, 'duplicate', 'maint')).toEqual({ ok: true });
    const batchId = r.ok ? r.batchId : '';
    const together = approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    expect(together.ok ? [] : together.problems.join(' ')).toMatch(/moves a piece out of track/);
    expect(getProduct(db, b as string)?.category).toBe('track');
  });

  it('a correction with an entry not in the lists keeps the product published (K9)', () => {
    const { db, key, hopper } = catalog();
    const r = send(db, key, [
      {
        kind: 'update',
        ref: 'c',
        productId: hopper,
        baseRevision: 1,
        changes: { roadNumber: '378212' },
        unlisted: [{ field: 'carTypeKey', text: 'Funny hopper' }],
      },
    ]);
    const batchId = r.ok ? r.batchId : '';
    const done = approveGroups(db, refs, batchId, groupsOf(db, batchId), who, {}, '');
    expect(done.ok ? [] : done.problems).toEqual([]);
    expect(getPublicProduct(db, hopper)).toMatchObject({ status: 'published', roadNumber: '378212' });
  });
});
