import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { CATEGORIES } from '@railtally/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createCatalogApp } from '../src/app.ts';
import { backupCatalog } from '../src/backup.ts';
import { BUNDLED_SEED_DIR } from '../src/config.ts';
import { openCatalog } from '../src/db.ts';
import { type ProductEdit, updateProduct, withdrawProduct } from '../src/edit.ts';
import { exportIsCurrent, writeExport } from '../src/export.ts';
import { changesSince, findMakerInWords, getProduct, searchProducts } from '../src/products.ts';
import { loadReferences } from '../src/references.ts';
import { catalogStats } from '../src/stats.ts';
import { applyUpload, NO_PACKS_IN_PACKS, planUpload, templateCsv, type UploadOptions } from '../src/upload.ts';

const refs = loadReferences(BUNDLED_SEED_DIR);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'rt-catalog-'));
  dirs.push(d);
  return d;
};

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON answers
const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();
/** A link from one pack to another, as stored before packs inside packs were refused (K1). */
function legacyNest(db: ReturnType<typeof openCatalog>, parent: string, child: string) {
  const id = (n: string) =>
    (db.prepare('SELECT id FROM products WHERE catalog_number = ?').get(n) as { id: string }).id;
  db.prepare('INSERT INTO product_contents (id, parent_id, child_id, quantity) VALUES (?, ?, ?, 1)').run(
    `legacy-${parent}-${child}`,
    id(parent),
    id(child),
  );
}

const csv = (rows: string[][]) => new TextEncoder().encode(rows.map((r) => r.join(',')).join('\n'));
const HEAD = [
  'category',
  'catalog_number',
  'name',
  'scale',
  'road_name',
  'road_number',
  'car_type',
  'release_label',
  'release_date',
  'msrp',
  'upc',
  'pieces_per_pack',
];
// 036000291452 is a valid UPC-A check digit; 036000291453 is not.
const ROWS = [
  [
    'rolling_stock',
    '50005840',
    'Cylindrical covered hopper',
    'N',
    'CN',
    '378211',
    'Cylindrical covered hopper',
    'Release 1',
    '2024-03',
    '27.95',
    '036000291452',
    '',
  ],
  [
    'rolling_stock',
    '50005841',
    'Cylindrical covered hopper',
    'N',
    'CN',
    '378219',
    'Cylindrical covered hopper',
    'Release 1',
    '2024-03',
    '27.95',
    '',
    '',
  ],
  ['track', '20-000', 'Unitrack straight 248 mm', 'N', '', '', '', '', '', '11.50', '', '4'],
  ['rolling_stock', '50005899', 'Mystery car', 'N', 'Not A Railroad', '1', '', '', '', '', '', ''],
  ['rolling_stock', '50005840', 'Same again', 'N', 'CN', '378211', '', '', '', '', '', ''],
  ['rolling_stock', '50005900', 'Bad barcode car', 'N', 'CN', '1', '', '', '', '', '036000291453', ''],
];

const options = (extra: Partial<UploadOptions> = {}): UploadOptions => ({
  manufacturerKey: 'mfr:atlas',
  licence: 'CC0-1.0',
  permission: 'Test: emailed permission, 2026-11-30',
  uploadedBy: 'tester',
  fileName: 'atlas.csv',
  ...extra,
});

describe('manufacturer upload', () => {
  it('reads prices as the app does and checks reporting marks (pre-beta review 7g)', () => {
    const db = openCatalog(':memory:');
    const head = ['category', 'catalog_number', 'name', 'msrp', 'reporting_mark'];
    const row = (n: string, msrp: string, mark = '') => ['rolling_stock', n, `Car ${n}`, msrp, mark];
    const plan = planUpload(
      db,
      refs,
      csv([
        head,
        row('1', '"27,95"'),
        row('2', '"$1,299.00"'),
        row('3', 'TBD'),
        row('4', '-25'),
        row('5', '10', 'cn'),
        row('6', '10', 'CN1'),
      ]),
      options(),
    );
    expect(plan.rows.map((r) => [r.fields.catalog_number, r.release?.msrpMinor, r.fields.reporting_mark])).toEqual([
      ['1', 2795, null],
      ['2', 129900, null],
      ['5', 1000, 'CN'],
    ]);
    expect(plan.problems.map((p) => [p.line, p.message])).toEqual([
      [4, 'msrp "TBD" isn\'t an amount'],
      [5, 'msrp "-25" isn\'t an amount'],
      [7, 'reporting mark "CN1" isn\'t 1-6 letters'],
    ]);
  });

  it('dry run sorts rows into new and problems, then applies only the good ones', () => {
    const db = openCatalog(':memory:');
    const plan = planUpload(db, refs, csv([HEAD, ...ROWS]), options());
    expect(plan.new.map((r) => r.catalogNumber)).toEqual(['50005840', '50005841', '20-000']);
    expect(plan.problems.map((p) => p.line)).toEqual([5, 6, 7]);
    expect(plan.problems[0]?.message).toMatch(/road name "Not A Railroad"/);
    expect(plan.problems[1]?.message).toMatch(/same catalog and road number as line 2/);
    expect(plan.problems[2]?.message).toMatch(/check digit/);
    expect(db.prepare('SELECT count(*) AS n FROM products').get()).toEqual({ n: 0 }); // dry run wrote nothing

    const result = applyUpload(db, refs, plan);
    expect(result).toMatchObject({ created: 3, updated: 0, unchanged: 0, skipped: 3 });

    const [hopper] = searchProducts(db, { catalog: '5840' });
    expect(hopper).toMatchObject({
      manufacturerKey: 'mfr:atlas',
      scaleKey: 'scale:n',
      roadNameKey: 'road:cn',
      roadNumber: '378211',
      source: 'manufacturer',
      licence: 'CC0-1.0',
      revision: 1,
      identifiers: [{ kind: 'upc', value: '036000291452' }],
    });
    expect(hopper?.releases).toEqual([
      {
        label: 'Release 1',
        on: '2024-03-01',
        precision: 'month',
        msrpMinor: 2795,
        msrpCurrency: 'USD',
        licence: 'CC0-1.0',
        credit: 'Product data from Atlas',
      },
    ]);
    expect(searchProducts(db, { barcode: '036000291452' }).map((p) => p.id)).toEqual([hopper?.id]);
    // A Code 128/39 scan: letters or no digits match no barcode, not every product (Codex, c1da3fc).
    expect(searchProducts(db, { barcode: 'AB-036000291452' })).toEqual([]);
    expect(searchProducts(db, { barcode: 'ABC' })).toEqual([]);
    expect(searchProducts(db, { q: 'cn hopper 378219' }).map((p) => p.roadNumber)).toEqual(['378219']);
    expect(searchProducts(db, { catalog: '20 000' })[0]).toMatchObject({ category: 'track', piecesPerPack: 4 });
  });

  it('a re-upload changes only what changed, adds a release and bumps the revision', () => {
    const db = openCatalog(':memory:');
    applyUpload(db, refs, planUpload(db, refs, csv([HEAD, ...ROWS.slice(0, 3)]), options()));
    const again = planUpload(db, refs, csv([HEAD, ...ROWS.slice(0, 3)]), options());
    expect([again.new.length, again.changed.length, again.unchanged.length]).toEqual([0, 0, 3]);

    const rerun = [...(ROWS[0] as string[])];
    rerun[7] = 'Release 2';
    rerun[8] = '2026-10';
    rerun[9] = '29.95';
    const plan = planUpload(db, refs, csv([HEAD, rerun]), options());
    expect(plan.changed).toHaveLength(1);
    expect(Object.keys(plan.changed[0]?.changes ?? {})).toEqual(['releases']);
    applyUpload(db, refs, plan);
    const [hopper] = searchProducts(db, { catalog: '50005840' });
    expect(hopper?.revision).toBe(2);
    expect(hopper?.releases.map((r) => r.label)).toEqual(['Release 1', 'Release 2']);
    expect(getProduct(db, hopper?.id ?? '')?.releases).toHaveLength(2);
  });

  it('keeps each release under its own licence and credit when a later upload changes them (Codex adversarial review 2026-12-09, batch 8)', () => {
    const db = openCatalog(':memory:');
    const byCredit = 'Atlas Model Railroad Co., CC BY 4.0';
    applyUpload(
      db,
      refs,
      planUpload(db, refs, csv([HEAD, ...ROWS.slice(0, 1)]), options({ licence: 'CC-BY-4.0', credit: byCredit })),
    );
    const rerun = [...(ROWS[0] as string[])];
    rerun[7] = 'Release 2';
    rerun[8] = '2026-10';
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([HEAD, rerun]),
        options({ licence: 'CC0-1.0', fileName: 'b.csv', credit: 'Thanks to Atlas' }),
      ),
    );
    const [hopper] = searchProducts(db, { catalog: '50005840' });
    // Release 1 is still CC BY data: the product as a whole keeps CC BY and its credit.
    expect(hopper).toMatchObject({ licence: 'CC-BY-4.0', credits: ['Thanks to Atlas', byCredit] });
    expect(hopper?.credit).toBe(`Thanks to Atlas; ${byCredit}`);
    expect(hopper?.releases.map((r) => [r.label, r.licence])).toEqual([
      ['Release 1', 'CC-BY-4.0'],
      ['Release 2', 'CC0-1.0'],
    ]);
  });

  it('a release stored before releases kept their terms keeps the earlier terms of the product (batch 8)', () => {
    const db = openCatalog(':memory:');
    const byCredit = 'Atlas Model Railroad Co., CC BY 4.0';
    applyUpload(
      db,
      refs,
      planUpload(db, refs, csv([HEAD, ...ROWS.slice(0, 1)]), options({ licence: 'CC-BY-4.0', credit: byCredit })),
    );
    // As an older version stored it: no terms on the release.
    db.prepare(
      `UPDATE products SET releases = '[{"label":"Release 1","on":"2024-03-01","precision":"month","msrpMinor":2795,"msrpCurrency":"USD"}]'`,
    ).run();
    // The same sheet under the same terms changes nothing (Antigravity review of 97f46d0).
    const same = planUpload(
      db,
      refs,
      csv([HEAD, ...ROWS.slice(0, 1)]),
      options({ licence: 'CC-BY-4.0', credit: byCredit }),
    );
    expect([same.changed.length, same.unchanged.length]).toEqual([0, 1]);
    const rerun = [...(ROWS[0] as string[])];
    rerun[7] = 'Release 2';
    rerun[8] = '2026-10';
    applyUpload(db, refs, planUpload(db, refs, csv([HEAD, rerun]), options({ licence: 'CC0-1.0', fileName: 'b.csv' })));
    const [hopper] = searchProducts(db, { catalog: '50005840' });
    expect(hopper?.licence).toBe('CC-BY-4.0');
    expect(hopper?.credits).toContain(byCredit);
  });

  it('never republishes a withdrawn product from a re-upload (adversarial review 2026-12-09 #11)', () => {
    const db = openCatalog(':memory:');
    applyUpload(db, refs, planUpload(db, refs, csv([HEAD, ...ROWS.slice(0, 2)]), options()));
    const [hopper] = searchProducts(db, { catalog: '50005840' });
    expect(withdrawProduct(db, hopper?.id ?? '', null, 'Private text', 'tester')).toEqual({ ok: true });

    // The same sheet again: the withdrawn row is a problem, the other is unchanged.
    const again = planUpload(db, refs, csv([HEAD, ...ROWS.slice(0, 2)]), options());
    expect(again.new).toHaveLength(0);
    expect(again.problems.map((p) => p.line)).toEqual([2]);
    expect(again.problems[0]?.message).toMatch(/withdrawn product/);
    expect(applyUpload(db, refs, again)).toMatchObject({ created: 0, skipped: 1 });
    expect(searchProducts(db, { catalog: '50005840' })).toHaveLength(0);

    // Withdrawn after the dry run: still left out when it's applied.
    const planned = planUpload(db, refs, csv([HEAD, ...ROWS.slice(1, 2)]), options({ fileName: 'b.csv' }));
    const [other] = searchProducts(db, { catalog: '50005841' });
    withdrawProduct(db, other?.id ?? '', null, 'Private text', 'tester');
    // The plan matched a live product, which is now withdrawn: nothing is created.
    expect(applyUpload(db, refs, planned)).toMatchObject({ created: 0 });
    expect(searchProducts(db, { catalog: '50005841' })).toHaveLength(0);
  });

  it('credits every manufacturer upload, CC0 too; the export keeps CC BY in its own folder and CREDITS.md', () => {
    const db = openCatalog(':memory:');
    // No credit line given: the maker's name, whatever the licence (the maintainer, 2026-12-02).
    const plain = planUpload(db, refs, csv([HEAD, ...ROWS.slice(0, 1)]), options({ licence: 'CC-BY-4.0' }));
    expect(plain.problems).toEqual([]);
    expect(plain.options.credit).toBe('Product data from Atlas');

    const credit = 'Product data from Atlas, CC BY 4.0';
    applyUpload(
      db,
      refs,
      planUpload(db, refs, csv([HEAD, ...ROWS.slice(0, 1)]), options({ licence: 'CC-BY-4.0', credit })),
    );
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([HEAD, ...ROWS.slice(2, 3)]),
        options({ manufacturerKey: 'mfr:kato', fileName: 'kato.csv' }),
      ),
    );

    const root = temp();
    const manifest = writeExport(db, root);
    expect(manifest.products).toBe(2);
    expect(manifest.files.map((f) => f.path)).toEqual([
      'cc-by/all.jsonl.gz',
      'cc-by/n.jsonl.gz',
      'cc0/all.jsonl.gz',
      'cc0/n.jsonl.gz',
    ]);
    const lines = gunzipSync(readFileSync(join(root, 'v1', 'cc-by', 'all.jsonl.gz')))
      .toString('utf8')
      .trim()
      .split('\n');
    expect(JSON.parse(lines[0] as string)).toMatchObject({ licence: 'CC-BY-4.0', credit });
    const credits = readFileSync(join(root, 'v1', 'CREDITS.md'), 'utf8');
    expect(credits).toContain(`- ${credit} (1 products)`);
    // The CC0 Kato upload is thanked too, in its own list.
    expect(credits.indexOf('- Product data from Kato (1 products)')).toBeGreaterThan(credits.indexOf('cc0/'));
    expect(getProduct(db, (searchProducts(db, { maker: 'mfr:kato', q: '' })[0] as { id: string }).id)?.credit).toBe(
      'Product data from Kato',
    );
  });

  it('refuses an unknown manufacturer and a file without the required columns', () => {
    const db = openCatalog(':memory:');
    expect(
      planUpload(db, refs, csv([HEAD, ...ROWS]), options({ manufacturerKey: 'mfr:nobody' })).problems[0]?.message,
    ).toMatch(/Unknown manufacturer/);
    expect(planUpload(db, refs, csv([['name'], ['x']]), options()).problems.map((p) => p.message)).toEqual([
      'Missing column "category".',
      'Missing column "catalog_number".',
    ]);
  });
});

describe('a list we put together (community upload, the maintainer 2026-12-14)', () => {
  const head = ['category', 'catalog_number', 'name', 'scale'];
  const kato = (name = 'Straight Track S248') =>
    csv([head, ['track', '20-000', name, 'N'], ['track', '20-010', 'Straight Track S186', 'N']]);
  const sourceOf = (db: ReturnType<typeof openCatalog>, n: string) =>
    db.prepare('SELECT source, licence, credit, revision FROM products WHERE catalog_number = ?').get(n);

  it('publishes as community, always CC0, with only the credit typed for it', () => {
    const db = openCatalog(':memory:');
    const plan = planUpload(
      db,
      refs,
      kato(),
      options({ manufacturerKey: 'mfr:kato', source: 'community', licence: 'CC-BY-4.0', credit: 'RailTally' }),
    );
    expect(plan.options).toMatchObject({ source: 'community', licence: 'CC0-1.0', credit: 'RailTally' });
    applyUpload(db, refs, plan);
    expect(sourceOf(db, '20-000')).toEqual({
      source: 'community',
      licence: 'CC0-1.0',
      credit: 'RailTally',
      revision: 1,
    });

    // No "Product data from Kato": the list isn't Kato's.
    const blank = openCatalog(':memory:');
    applyUpload(
      blank,
      refs,
      planUpload(blank, refs, kato(), options({ manufacturerKey: 'mfr:kato', source: 'community' })),
    );
    expect(sourceOf(blank, '20-000')).toMatchObject({ source: 'community', credit: null });
  });

  it('a relabel keeps a release given under other terms unless the file has its columns (V3)', () => {
    const db = openCatalog(':memory:');
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        kato(),
        options({ manufacturerKey: 'mfr:kato', licence: 'CC-BY-4.0', credit: 'RailTally', source: 'manufacturer' }),
      ),
    );
    db.prepare(
      `UPDATE products SET releases = '[{"label":"R1","on":"2024-03-01","precision":"month","msrpMinor":2795,"msrpCurrency":"USD","licence":"CC-BY-4.0","credit":"Product data from Kato"}]' WHERE catalog_number = '20-000'`,
    ).run();
    const plan = planUpload(
      db,
      refs,
      csv([
        [...head, 'release_label', 'release_date'],
        ['track', '20-000', 'Straight Track S248', 'N', 'R1', '2024-04-01'],
        ['track', '20-010', 'Straight Track S186', 'N', '', ''],
      ]),
      options({ manufacturerKey: 'mfr:kato', source: 'community', credit: 'RailTally', relabel: true }),
    );
    expect(plan.problems.map((p) => [p.line, p.message])).toEqual([[2, expect.stringContaining('missing: msrp')]]);
  });

  it("relabels the same people's own list, but never replaces a manufacturer's", () => {
    const db = openCatalog(':memory:');
    const asMaker = (credit: string | null) =>
      options({ manufacturerKey: 'mfr:kato', licence: 'CC-BY-4.0', credit, source: 'manufacturer' });
    applyUpload(db, refs, planUpload(db, refs, kato(), asMaker('RailTally')));
    expect(sourceOf(db, '20-000')).toMatchObject({ source: 'manufacturer', licence: 'CC-BY-4.0' });

    // The same credit alone isn't enough: relabelling is ticked on purpose (Codex adversarial
    // review of 0d2125d).
    const unticked = planUpload(
      db,
      refs,
      kato(),
      options({ manufacturerKey: 'mfr:kato', source: 'community', credit: 'RailTally' }),
    );
    expect(unticked.rows).toEqual([]);
    expect(unticked.problems).toHaveLength(2);

    // Uploaded as the manufacturer's by mistake: relabel with the same credit.
    const fix = planUpload(
      db,
      refs,
      kato(),
      options({ manufacturerKey: 'mfr:kato', source: 'community', credit: 'RailTally', relabel: true }),
    );
    expect(fix.problems).toEqual([]);
    expect(fix.changed[0]?.changes).toMatchObject({
      source: ['manufacturer', 'community'],
      licence: ['CC-BY-4.0', 'CC0-1.0'],
    });
    // Only what the dry run showed: 20-010 changes in between, so Publish leaves it for a fresh
    // dry run (Codex review of 10d8d6f).
    applyUpload(db, refs, planUpload(db, refs, kato(), asMaker('RailTally')));
    applyUpload(
      db,
      refs,
      planUpload(db, refs, csv([head, ['track', '20-010', 'Straight Track S186 (new)', 'N']]), asMaker('RailTally')),
    );
    const republished = planUpload(db, refs, kato(), fix.options);
    expect(republished.problems.map((p) => p.line)).toEqual([3]);
    applyUpload(db, refs, republished);
    expect(sourceOf(db, '20-000')).toEqual({
      source: 'community',
      licence: 'CC0-1.0',
      credit: 'RailTally',
      revision: 2,
    });
    expect(sourceOf(db, '20-010')).toMatchObject({ source: 'manufacturer', revision: 2 });

    // A manufacturer's own list (another credit) is left alone.
    const other = openCatalog(':memory:');
    applyUpload(other, refs, planUpload(other, refs, kato(), asMaker(null)));
    const refused = planUpload(
      other,
      refs,
      kato('Renamed'),
      options({ manufacturerKey: 'mfr:kato', source: 'community' }),
    );
    expect(refused.rows).toEqual([]);
    expect(refused.problems.map((p) => p.message)).toEqual([
      "already in the catalog from the manufacturer's own list (Product data from Kato), which a community list doesn't replace",
      "already in the catalog from the manufacturer's own list (Product data from Kato), which a community list doesn't replace",
    ]);
    expect(sourceOf(other, '20-000')).toMatchObject({ source: 'manufacturer', revision: 1 });
  });

  it("Publish rechecks: a manufacturer's list published since the dry run stays (Codex adversarial review of 0d2125d)", () => {
    const db = openCatalog(':memory:');
    const pack = csv([
      [...head, 'pieces_per_pack', 'contents'],
      ['track', '20-000', 'Ours', 'N', '1', '20-010 x2'],
      ['track', '20-010', 'Straight Track S186', 'N', '4', ''],
    ]);
    const ours = planUpload(db, refs, pack, options({ manufacturerKey: 'mfr:kato', source: 'community' }));
    expect(ours.new).toHaveLength(2);
    // Meanwhile Kato's own list goes in.
    applyUpload(db, refs, planUpload(db, refs, kato(), options({ manufacturerKey: 'mfr:kato', licence: 'CC-BY-4.0' })));
    const result = applyUpload(db, refs, ours);
    expect(result).toMatchObject({ created: 0, updated: 0, skipped: 2 });
    expect(sourceOf(db, '20-000')).toMatchObject({ source: 'manufacturer', licence: 'CC-BY-4.0', revision: 1 });
    expect(db.prepare('SELECT count(*) AS n FROM product_contents').get()).toEqual({ n: 0 });
  });

  it('a track pack naming a kept track product passes, though a refused row says otherwise (U5)', () => {
    const db = openCatalog(':memory:');
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([head, ['track', '24-818', 'Terminal Unijoiner', 'N']]),
        options({ manufacturerKey: 'mfr:kato', licence: 'CC-BY-4.0' }),
      ),
    );
    const plan = planUpload(
      db,
      refs,
      csv([
        [...head, 'pieces_per_pack', 'contents'],
        ['track', '20-000', 'Ours', 'N', '1', '24-818 x2'],
        ['accessory', '24-818', 'Terminal Unijoiner', 'N', '1', ''],
      ]),
      options({ manufacturerKey: 'mfr:kato', source: 'community' }),
    );
    expect(plan.problems.map((p) => [p.line, p.message])).toEqual([
      [3, expect.stringContaining("which a community list doesn't replace")],
    ]);
    expect(plan.rows.map((r) => r.fields.catalog_number)).toEqual(['20-000']);
  });

  it("a track pack can't name a kept manufacturer product that isn't track (Codex review of 10d8d6f)", () => {
    const db = openCatalog(':memory:');
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([head, ['accessory', '24-818', 'Terminal Unijoiner', 'N']]),
        options({ manufacturerKey: 'mfr:kato', licence: 'CC-BY-4.0' }),
      ),
    );
    const plan = planUpload(
      db,
      refs,
      csv([
        [...head, 'pieces_per_pack', 'contents'],
        ['track', '20-000', 'Ours', 'N', '1', '24-818 x2'],
        ['track', '24-818', 'Terminal Unijoiner', 'N', '1', ''],
      ]),
      options({ manufacturerKey: 'mfr:kato', source: 'community' }),
    );
    expect(plan.rows).toEqual([]);
    expect(plan.problems.map((p) => [p.line, p.message])).toEqual([
      [3, expect.stringContaining("which a community list doesn't replace")],
      [2, "contents name a product that won't be track after this upload"],
    ]);

    // Published as an accessory after the dry run: Publish keeps the pack's contents out.
    const later = openCatalog(':memory:');
    const ours = planUpload(
      later,
      refs,
      csv([
        [...head, 'pieces_per_pack', 'contents'],
        ['track', '20-000', 'Ours', 'N', '1', '24-818 x2'],
        ['track', '24-818', 'Terminal Unijoiner', 'N', '1', ''],
      ]),
      options({ manufacturerKey: 'mfr:kato', source: 'community' }),
    );
    expect(ours.problems).toEqual([]);
    applyUpload(
      later,
      refs,
      planUpload(
        later,
        refs,
        csv([head, ['accessory', '24-818', 'Terminal Unijoiner', 'N']]),
        options({ manufacturerKey: 'mfr:kato', licence: 'CC-BY-4.0' }),
      ),
    );
    applyUpload(later, refs, ours);
    expect(sourceOf(later, '24-818')).toMatchObject({ source: 'manufacturer' });
    expect(later.prepare('SELECT count(*) AS n FROM product_contents').get()).toEqual({ n: 0 });
  });

  it('relabels only rows the dry run kept (Codex review of 0b0f1d3)', () => {
    const db = openCatalog(':memory:');
    const asMaker = options({ manufacturerKey: 'mfr:kato', licence: 'CC-BY-4.0', credit: 'RailTally' });
    applyUpload(db, refs, planUpload(db, refs, kato(), asMaker));
    const plan = planUpload(
      db,
      refs,
      csv([
        [...head, 'pieces_per_pack', 'contents'],
        ['track', '20-000', 'Straight Track S248', 'N', '1', 'S99 x2'],
        ['track', '20-010', 'Straight Track S186', 'N', '4', ''],
      ]),
      options({ manufacturerKey: 'mfr:kato', source: 'community', credit: 'RailTally', relabel: true }),
    );
    expect(plan.problems.map((p) => p.line)).toEqual([2]);
    const ids = (n: string) =>
      (db.prepare('SELECT id FROM products WHERE catalog_number = ?').get(n) as { id: string }).id;
    expect(Object.keys(plan.options.relabelOnly ?? {})).toEqual([ids('20-010')]);
  });

  it('a pack whose piece is left out falls back to the stored piece, and is checked again (Codex review of 8c39b02)', () => {
    const db = openCatalog(':memory:');
    const asOurs = options({ manufacturerKey: 'mfr:kato', source: 'community' });
    applyUpload(db, refs, planUpload(db, refs, csv([head, ['accessory', '24-818', 'Joiner', 'N']]), asOurs));
    const plan = planUpload(
      db,
      refs,
      csv([
        [...head, 'pieces_per_pack', 'contents'],
        ['track', '20-000', 'Pack', 'N', '1', '24-818 x2'],
        ['track', '24-818', 'Joiner', 'N', '1', 'S99 x1'],
      ]),
      asOurs,
    );
    expect(plan.rows).toEqual([]);
    expect(plan.problems.map((p) => p.line).sort()).toEqual([2, 3]);
  });

  it('a pack counts the categories left after Publish (Codex review of 0b0f1d3)', () => {
    const db = openCatalog(':memory:');
    // One number, two road numbers: the manufacturer's is track; ours is fixed from accessory.
    const withRoad = ['category', 'catalog_number', 'name', 'scale', 'road_number'];
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([withRoad, ['track', '24-818', 'Joiner', 'N', '1']]),
        options({ manufacturerKey: 'mfr:kato', licence: 'CC-BY-4.0' }),
      ),
    );
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([withRoad, ['accessory', '24-818', 'Joiner', 'N', '2']]),
        options({ manufacturerKey: 'mfr:kato', source: 'community' }),
      ),
    );
    const plan = planUpload(
      db,
      refs,
      csv([
        [...withRoad, 'pieces_per_pack', 'contents'],
        ['track', '20-000', 'Ours', 'N', '', '1', '24-818 x2'],
        ['track', '24-818', 'Joiner', 'N', '1', '1', ''],
        ['track', '24-818', 'Joiner', 'N', '2', '1', ''],
      ]),
      options({ manufacturerKey: 'mfr:kato', source: 'community' }),
    );
    expect(plan.problems.map((p) => p.line)).toEqual([3]); // the manufacturer's row only
    expect(plan.rows.map((r) => r.line)).toEqual([2, 4]);
  });

  it("a manufacturer's own list takes over a community product", () => {
    const db = openCatalog(':memory:');
    applyUpload(db, refs, planUpload(db, refs, kato(), options({ manufacturerKey: 'mfr:kato', source: 'community' })));
    const plan = planUpload(db, refs, kato(), options({ manufacturerKey: 'mfr:kato', licence: 'CC-BY-4.0' }));
    expect(plan.changed[0]?.changes).toMatchObject({ source: ['community', 'manufacturer'] });
    applyUpload(db, refs, plan);
    expect(sourceOf(db, '20-000')).toMatchObject({
      source: 'manufacturer',
      licence: 'CC-BY-4.0',
      credit: 'Product data from Kato',
    });
  });
});

describe('a column left out of an upload keeps what each product has (the maintainer 2026-12-14)', () => {
  const full = [
    'category',
    'catalog_number',
    'name',
    'scale',
    'track_system',
    'pieces_per_pack',
    'reporting_mark',
    'is_kit',
    'jan',
    'upc',
  ];
  const stored = (db: ReturnType<typeof openCatalog>) => ({
    product: db
      .prepare(
        'SELECT scale_key, track_system_key, pieces_per_pack, reporting_mark, is_kit, revision FROM products WHERE catalog_number = ?',
      )
      .get('20-000'),
    codes: (
      db
        .prepare(
          "SELECT kind || ':' || value AS c FROM product_identifiers WHERE product_id = (SELECT id FROM products WHERE catalog_number = '20-000') ORDER BY kind",
        )
        .all() as { c: string }[]
    ).map((r) => r.c),
  });
  const first = () => {
    const db = openCatalog(':memory:');
    const plan = planUpload(
      db,
      refs,
      csv([
        full,
        [
          'track',
          '20-000',
          'Straight Track S248',
          'N',
          'Kato Unitrack',
          '4',
          'KATX',
          'yes',
          '4006381333931',
          '036000291452',
        ],
      ]),
      options({ manufacturerKey: 'mfr:kato' }),
    );
    expect(plan.problems).toEqual([]);
    applyUpload(db, refs, plan);
    return db;
  };

  it('a file with only the required columns changes nothing', () => {
    const db = first();
    const before = stored(db);
    expect(before.codes).toEqual(['jan:4006381333931', 'upc:036000291452']);
    const plan = planUpload(
      db,
      refs,
      csv([
        ['category', 'catalog_number', 'name'],
        ['track', '20-000', 'Straight Track S248'],
      ]),
      options({ manufacturerKey: 'mfr:kato' }),
    );
    expect(plan.unchanged).toHaveLength(1);
    applyUpload(db, refs, plan);
    expect(stored(db)).toEqual(before);
  });

  it('a barcode column replaces only its own kind; an empty cell clears it', () => {
    const db = first();
    const head = ['category', 'catalog_number', 'name', 'jan'];
    // Same JAN: unchanged, and the UPC (no column) stays.
    expect(
      planUpload(
        db,
        refs,
        csv([head, ['track', '20-000', 'Straight Track S248', '4006381333931']]),
        options({ manufacturerKey: 'mfr:kato' }),
      ).unchanged,
    ).toHaveLength(1);
    // The JAN column is there and empty: the JAN goes, the UPC stays.
    const plan = planUpload(
      db,
      refs,
      csv([head, ['track', '20-000', 'Straight Track S248', '']]),
      options({ manufacturerKey: 'mfr:kato' }),
    );
    expect(plan.changed[0]?.changes).toEqual({ identifiers: [['jan:04006381333931'], []] }); // stored as GTIN-14
    applyUpload(db, refs, plan);
    expect(stored(db).codes).toEqual(['upc:036000291452']);
  });

  it('a column that is there and empty clears that field, and only that one', () => {
    const db = first();
    const plan = planUpload(
      db,
      refs,
      csv([
        ['category', 'catalog_number', 'name', 'reporting_mark'],
        ['track', '20-000', 'Straight Track S248', ''],
      ]),
      options({ manufacturerKey: 'mfr:kato' }),
    );
    expect(plan.changed[0]?.changes).toEqual({ reporting_mark: ['KATX', null] });
    applyUpload(db, refs, plan);
    expect(stored(db).product).toEqual({
      scale_key: 'scale:n',
      track_system_key: expect.stringContaining('kato'),
      pieces_per_pack: 4,
      reporting_mark: null,
      is_kit: 1,
      revision: 2,
    });
  });

  it('a variety pack without a pieces column is checked with its stored pack size', () => {
    const db = first();
    const plan = planUpload(
      db,
      refs,
      csv([
        ['category', 'catalog_number', 'name', 'contents'],
        ['track', '20-000', 'Straight Track S248', '20-010 x2'],
        ['track', '20-010', 'Straight Track S186', ''],
      ]),
      options({ manufacturerKey: 'mfr:kato' }),
    );
    expect(plan.problems.map((p) => [p.line, p.message])).toEqual([
      [2, 'a track pack with contents has 1 piece per pack (its pieces are in contents)'],
    ]);
  });

  it('a kept link is checked by the product it points at, not others with its catalog number', () => {
    const db = openCatalog(':memory:');
    const kato = options({ manufacturerKey: 'mfr:kato' });
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          ['category', 'catalog_number', 'name', 'contents'],
          ['track', '20-010', 'Straight Track S186', ''],
          ['track', '20-860', 'Track Set', '20-010 x4'],
        ]),
        kato,
      ),
    );
    // A freight car later shares the number under a road number (another product).
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          ['category', 'catalog_number', 'name', 'road_number'],
          ['rolling_stock', '20-010', 'Boxcar', '1234'],
        ]),
        kato,
      ),
    );
    const plan = planUpload(
      db,
      refs,
      csv([
        ['category', 'catalog_number', 'name'],
        ['track', '20-860', 'Track Set Renamed'],
      ]),
      kato,
    );
    expect(plan.problems).toEqual([]);
    expect({ n: plan.new.length, c: plan.changed.length, u: plan.unchanged.length }).toEqual({ n: 0, c: 1, u: 0 });
  });

  it('a stored variety pack keeps its 1-piece rule when the contents column is left out', () => {
    const db = openCatalog(':memory:');
    const kato = options({ manufacturerKey: 'mfr:kato' });
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          ['category', 'catalog_number', 'name', 'contents'],
          ['track', '20-010', 'Straight Track S186', ''],
          ['track', '20-860', 'Track Set', '20-010 x4'],
        ]),
        kato,
      ),
    );
    const plan = planUpload(
      db,
      refs,
      csv([
        ['category', 'catalog_number', 'name', 'pieces_per_pack'],
        ['track', '20-860', 'Track Set', '4'],
      ]),
      kato,
    );
    expect(plan.problems.map((p) => p.message)).toEqual([
      'a track pack with contents has 1 piece per pack (its pieces are in contents)',
    ]);
  });

  it('a release row without date or price columns keeps the stored date and price', () => {
    const db = openCatalog(':memory:');
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          ['category', 'catalog_number', 'name', 'release_label', 'release_date', 'msrp'],
          ['track', '20-000', 'Straight Track S248', 'Run 1', '2024-05', '27.95'],
        ]),
        options({ manufacturerKey: 'mfr:kato' }),
      ),
    );
    const plan = planUpload(
      db,
      refs,
      csv([
        ['category', 'catalog_number', 'name', 'release_label', 'release_date'],
        ['track', '20-000', 'Straight Track S248', 'Run 1', '2024-06'],
      ]),
      options({ manufacturerKey: 'mfr:kato' }),
    );
    applyUpload(db, refs, plan);
    const row = db.prepare("SELECT releases FROM products WHERE catalog_number = '20-000'").get() as {
      releases: string;
    };
    expect(
      (JSON.parse(row.releases) as { label: string; on: string; msrpMinor: number; msrpCurrency: string }[]).map(
        (r) => [r.label, r.on, r.msrpMinor, r.msrpCurrency],
      ),
    ).toEqual([['Run 1', '2024-06-01', 2795, 'USD']]);
  });

  describe('a list under other terms must bring every column the product has data in', () => {
    const byKato = options({ manufacturerKey: 'mfr:kato', licence: 'CC-BY-4.0', credit: 'Data from Kato' });
    const published = () => {
      const db = openCatalog(':memory:');
      applyUpload(
        db,
        refs,
        planUpload(
          db,
          refs,
          csv([
            ['category', 'catalog_number', 'name', 'scale', 'jan'],
            ['track', '20-000', 'Straight Track S248', 'N', '4006381333931'],
          ]),
          byKato,
        ),
      );
      return db;
    };
    const partial = csv([
      ['category', 'catalog_number', 'name'],
      ['track', '20-000', 'Straight Track S248'],
    ]);

    it('the same terms may leave columns out', () => {
      const db = published();
      expect(planUpload(db, refs, partial, byKato).unchanged).toHaveLength(1);
    });

    it('a new credit line or licence may not, and Publish checks again', () => {
      const db = published();
      const plan = planUpload(db, refs, partial, { ...byKato, credit: 'Someone else' });
      expect(plan.problems.map((p) => p.message)).toEqual([
        'published before under other terms (CC-BY-4.0, credit "Data from Kato"): a list under new terms must include every column this product has data in (missing: scale, jan)',
      ]);
      // Dry run under the old terms, terms changed by another upload before Publish.
      const early = planUpload(db, refs, partial, { ...byKato, licence: 'CC0-1.0', credit: undefined });
      expect(early.problems).toHaveLength(1);
      const full = csv([
        ['category', 'catalog_number', 'name', 'scale', 'jan'],
        ['track', '20-000', 'Straight Track S248', 'N', ''],
      ]);
      const ok = planUpload(db, refs, full, { ...byKato, credit: 'Someone else' });
      expect(ok.problems).toEqual([]);
      expect(applyUpload(db, refs, ok).updated).toBe(1);
    });

    it('a public-domain product may go on under any terms', () => {
      const db = openCatalog(':memory:');
      applyUpload(
        db,
        refs,
        planUpload(
          db,
          refs,
          csv([
            ['category', 'catalog_number', 'name', 'scale'],
            ['track', '20-000', 'Straight Track S248', 'N'],
          ]),
          options({ manufacturerKey: 'mfr:kato' }),
        ),
      );
      const plan = planUpload(db, refs, partial, byKato);
      expect(plan.problems).toEqual([]);
      applyUpload(db, refs, plan);
      expect(db.prepare("SELECT scale_key, licence FROM products WHERE catalog_number = '20-000'").get()).toEqual({
        scale_key: 'scale:n',
        licence: 'CC-BY-4.0',
      });
    });

    it('a release row under new terms must bring the date and price that release has', () => {
      const db = openCatalog(':memory:');
      const releaseHead = ['category', 'catalog_number', 'name', 'release_label', 'release_date', 'msrp'];
      applyUpload(
        db,
        refs,
        planUpload(
          db,
          refs,
          csv([releaseHead, ['track', '20-000', 'Straight Track S248', 'Run 1', '2024-05', '27.95']]),
          byKato,
        ),
      );
      const short = csv([
        ['category', 'catalog_number', 'name', 'release_label', 'release_date'],
        ['track', '20-000', 'Straight Track S248', 'Run 1', '2024-06'],
      ]);
      // Same terms: fine. A new credit line: the price would go on under it.
      expect(planUpload(db, refs, short, byKato).problems).toEqual([]);
      expect(planUpload(db, refs, short, { ...byKato, credit: 'Someone else' }).problems.map((p) => p.message)).toEqual(
        [
          'published before under other terms (CC-BY-4.0, credit "Data from Kato"): a list under new terms must include every column this product has data in (missing: msrp)',
        ],
      );
    });

    it('a release sent again unchanged keeps its own terms and is not a problem', () => {
      const db = openCatalog(':memory:');
      const releaseHead = ['category', 'catalog_number', 'name', 'release_label', 'release_date', 'msrp'];
      applyUpload(
        db,
        refs,
        planUpload(
          db,
          refs,
          csv([releaseHead, ['track', '20-000', 'Straight Track S248', 'Run 1', '2024-05', '27.95']]),
          byKato,
        ),
      );
      // The product moves to a new credit line; the release keeps the old one.
      const usa = { ...byKato, credit: 'Kato USA' };
      applyUpload(
        db,
        refs,
        planUpload(
          db,
          refs,
          csv([
            ['category', 'catalog_number', 'name'],
            ['track', '20-000', 'Straight Track S248'],
          ]),
          usa,
        ),
      );
      const again = csv([
        ['category', 'catalog_number', 'name', 'release_label', 'release_date'],
        ['track', '20-000', 'Straight Track S248', 'Run 1', '2024-05'],
      ]);
      const plan = planUpload(db, refs, again, usa);
      expect([plan.problems, plan.unchanged.length]).toEqual([[], 1]);
    });

    it('a pack under new terms may name a piece listed later in the same file', () => {
      const db = openCatalog(':memory:');
      const head = ['category', 'catalog_number', 'name', 'contents'];
      applyUpload(
        db,
        refs,
        planUpload(
          db,
          refs,
          csv([head, ['track', '20-010', 'Straight Track S186', ''], ['track', '20-860', 'Track Set', '20-010 x4']]),
          byKato,
        ),
      );
      const plan = planUpload(
        db,
        refs,
        csv([head, ['track', '20-860', 'Track Set', '20-020 x2'], ['track', '20-020', 'Straight Track S124', '']]),
        { ...byKato, credit: 'Someone else' },
      );
      expect(plan.problems).toEqual([]);
      expect(applyUpload(db, refs, plan)).toMatchObject({ created: 1, updated: 1, skipped: 0 });
      expect(db.prepare("SELECT credit FROM products WHERE catalog_number = '20-860'").get()).toEqual({
        credit: 'Someone else',
      });
    });

    it('Publish skips a pack under new terms that names a piece staying private, and goes on', () => {
      const db = openCatalog(':memory:');
      const head = ['category', 'catalog_number', 'name', 'contents'];
      const other = { ...byKato, credit: 'Someone else' };
      applyUpload(
        db,
        refs,
        planUpload(
          db,
          refs,
          csv([head, ['track', '20-010', 'Straight Track S186', ''], ['track', '20-860', 'Track Set', '20-010 x4']]),
          byKato,
        ),
      );
      applyUpload(db, refs, planUpload(db, refs, csv([head, ['track', '20-020', 'Straight Track S124', '']]), other));
      // Waiting for a list entry: not public, and an unchanged row doesn't publish it.
      db.prepare("UPDATE products SET status = 'needs_reference' WHERE catalog_number = '20-020'").run();
      const plan = planUpload(
        db,
        refs,
        csv([
          head,
          ['track', '20-860', 'Track Set', '20-020 x2'],
          ['track', '20-020', 'Straight Track S124', ''],
          ['track', '20-030', 'Straight Track S62', ''],
        ]),
        other,
      );
      expect(plan.problems).toEqual([]);
      expect(applyUpload(db, refs, plan)).toMatchObject({ created: 1, skipped: 1 });
      expect(db.prepare("SELECT credit FROM products WHERE catalog_number = '20-860'").get()).toEqual({
        credit: 'Data from Kato',
      });
    });

    it('a waiting piece this Publish makes public counts, listed before the pack', () => {
      const db = openCatalog(':memory:');
      const head = ['category', 'catalog_number', 'name', 'contents'];
      const other = { ...byKato, credit: 'Someone else' };
      applyUpload(
        db,
        refs,
        planUpload(
          db,
          refs,
          csv([
            head,
            ['track', '20-010', 'Straight Track S186', ''],
            ['track', '20-020', 'Straight Track S124', ''],
            ['track', '20-860', 'Track Set', '20-010 x4'],
          ]),
          byKato,
        ),
      );
      db.prepare("UPDATE products SET status = 'needs_reference' WHERE catalog_number = '20-020'").run();
      const plan = planUpload(
        db,
        refs,
        csv([head, ['track', '20-020', 'Straight Track S124', ''], ['track', '20-860', 'Track Set', '20-020 x2']]),
        other,
      );
      expect(plan.problems).toEqual([]);
      expect(applyUpload(db, refs, plan)).toMatchObject({ updated: 2, skipped: 0 });
      expect(
        db
          .prepare(
            "SELECT p.credit, c.quantity, k.status FROM products p JOIN product_contents c ON c.parent_id = p.id JOIN products k ON k.id = c.child_id WHERE p.catalog_number = '20-860'",
          )
          .all(),
      ).toEqual([{ credit: 'Someone else', quantity: 2, status: 'published' }]);
    });

    it('Publish refuses a pack under new terms whose new contents can no longer be written', () => {
      const db = openCatalog(':memory:');
      const head = ['category', 'catalog_number', 'name', 'contents'];
      applyUpload(
        db,
        refs,
        planUpload(
          db,
          refs,
          csv([
            head,
            ['track', '20-010', 'Straight Track S186', ''],
            ['track', '20-020', 'Straight Track S124', ''],
            ['track', '20-860', 'Track Set', '20-010 x4'],
          ]),
          byKato,
        ),
      );
      const plan = planUpload(db, refs, csv([head, ['track', '20-860', 'Track Set', '20-020 x2']]), {
        ...byKato,
        credit: 'Someone else',
      });
      expect(plan.problems).toEqual([]);
      const piece = db.prepare("SELECT id FROM products WHERE catalog_number = '20-020'").get() as { id: string };
      expect(withdrawProduct(db, piece.id, null, 'Gone', 'tester')).toEqual({ ok: true });
      expect(applyUpload(db, refs, plan).skipped).toBe(1);
      expect(db.prepare("SELECT credit FROM products WHERE catalog_number = '20-860'").get()).toEqual({
        credit: 'Data from Kato',
      });
    });

    it('Publish refuses a row whose product changed terms after the dry run', () => {
      const db = published();
      const plan = planUpload(db, refs, partial, byKato);
      expect(plan.problems).toEqual([]);
      // Another list under a new credit line goes in first, with every column.
      applyUpload(
        db,
        refs,
        planUpload(
          db,
          refs,
          csv([
            ['category', 'catalog_number', 'name', 'scale', 'jan'],
            ['track', '20-000', 'Straight Track S248', 'N', '4006381333931'],
          ]),
          { ...byKato, credit: 'Kato USA' },
        ),
      );
      // The dry run's terms (credit "Data from Kato") now differ from the product's.
      const result = applyUpload(db, refs, plan);
      expect([result.updated, result.skipped]).toEqual([0, 1]);
    });
  });
});

describe('upload template', () => {
  it('its example row is skipped if left in', () => {
    const db = openCatalog(':memory:');
    const plan = planUpload(db, refs, new TextEncoder().encode(templateCsv()), options());
    expect([plan.new.length, plan.problems.length]).toEqual([0, 0]);
  });
});

describe('catalog web service', () => {
  const app = (ratePerMinute = 60) => {
    const db = openCatalog(':memory:');
    applyUpload(db, refs, planUpload(db, refs, csv([HEAD, ...ROWS.slice(0, 3)]), options()));
    const exportsDir = temp();
    writeExport(db, exportsDir);
    return {
      db,
      exportsDir,
      app: createCatalogApp({
        db: () => db,
        exportsDir,
        publicUrl: 'https://catalog.example',
        ratePerMinute,
        clientAddress: (req) => req.headers.get('x-test-peer') ?? 'x',
      }),
    };
  };

  it('shows scenery, vehicles and figures as accessories to installs that only know the old six', async () => {
    const { db, app: a } = app();
    const rows = [
      ['scenery', 'ZQ-T1', 'Deciduous trees', 'HO', '', '', '', '', '', '', '', ''],
      ['vehicle', 'ZQ-V1', 'Pickup truck', 'HO', '', '', '', '', '', '', '', ''],
      ['figure', 'ZQ-F1', 'Track workers', 'HO', '', '', '', '', '', '', '', ''],
    ];
    const plan = planUpload(db, refs, csv([HEAD, ...rows]), options({ manufacturerKey: 'mfr:woodland-scenics' }));
    expect(plan.problems).toEqual([]);
    applyUpload(db, refs, plan);

    const categories = async (path: string, headers: Record<string, string> = {}) => {
      const body = await json(a.request(path, { headers }));
      return (body.products ?? [body]).map((p: { category: string }) => p.category).sort();
    };
    // RailTally 0.6 sends no header: every product still fits its six categories.
    expect(await categories('/api/v1/products?catalog=ZQ')).toEqual(['accessory', 'accessory', 'accessory']);
    // A newer install says what it knows and gets the real categories.
    const all = { 'x-railtally-categories': CATEGORIES.join(',') };
    expect(await categories('/api/v1/products?catalog=ZQ', all)).toEqual(['figure', 'scenery', 'vehicle']);
    // One category only (an item's Edit page in RailTally, 2026-12-13).
    expect(await categories('/api/v1/products?catalog=ZQ&category=scenery', all)).toEqual(['scenery']);
    // As the client sees them: an older install's accessories take in what it doesn't know.
    expect(await categories('/api/v1/products?catalog=ZQ&category=accessory')).toEqual([
      'accessory',
      'accessory',
      'accessory',
    ]);
    expect(await categories('/api/v1/products?catalog=ZQ&category=accessory', all)).toEqual([]);
    expect(await categories('/api/v1/products?catalog=ZQ&category=scenery')).toEqual([]);
    // Knowing only some of them: the rest still read as accessories.
    const some = { 'x-railtally-categories': 'locomotive, scenery ,accessory' };
    expect(await categories('/api/v1/products?catalog=ZQ', some)).toEqual(['accessory', 'accessory', 'scenery']);
    expect(await categories('/api/v1/products?catalog=ZQ&category=scenery', some)).toEqual(['scenery']);
    const id = (await json(a.request('/api/v1/products?catalog=ZQ-V1', { headers: all }))).products[0].id;
    expect(await categories(`/api/v1/products/${id}`)).toEqual(['accessory']);
    expect(await categories(`/api/v1/products/${id}`, all)).toEqual(['vehicle']);
    // Shared caches keep one answer per header value.
    expect((await a.request('/api/v1/products?catalog=ZQ')).headers.get('vary')).toContain('X-RailTally-Categories');
    expect((await a.request(`/api/v1/products/${id}`)).headers.get('vary')).toContain('X-RailTally-Categories');
    // Old categories pass through untouched either way.
    expect(await categories('/api/v1/products?catalog=5840')).toEqual(['rolling_stock']);
  });

  it('searches, returns one product, lists changes, and serves the export', async () => {
    const { app: a } = app();
    const found = await json(a.request('/api/v1/products?catalog=5840'));
    expect(found.products).toHaveLength(1);
    const one = await a.request(`/api/v1/products/${found.products[0].id}`);
    expect((await json(one)).roadNumber).toBe('378211');
    // RailTally calls from its server: no cross-site access for other websites (2026-12-02).
    expect(one.headers.get('access-control-allow-origin')).toBeNull();
    expect((await a.request('/api/v1/products/nope')).status).toBe(404);
    expect((await a.request('/api/v1/products')).status).toBe(400);
    expect((await json(a.request('/api/v1/changes?since=0'))).changes).toHaveLength(3);
    const manifest = await a.request('/exports/v1/manifest.json');
    expect((await json(manifest)).products).toBe(3);
    expect((await a.request('/exports/v1/..%2F..%2Fcatalog.sqlite')).status).toBe(404);
    expect((await a.request('/exports/v1/%E0%A4%A')).status).toBe(404); // a broken escape (L2 review F3)
    expect((await json(a.request('/healthz'))).products).toBe(3);
    expect(await (await a.request('/')).text()).toContain('<b>3</b><span>Products</span>');
  });

  it('keeps unpublished products private, and pages changes without skipping ties (L2 review A6, F1)', async () => {
    const { db, app: a } = app();
    const ids = (db.prepare('SELECT id FROM products ORDER BY id').all() as { id: string }[]).map((r) => r.id);
    // All three changed in the same millisecond; one waits for a reference fix.
    db.prepare('UPDATE products SET updated_at = 1000').run();
    db.prepare("UPDATE products SET status = 'needs_reference' WHERE id = ?").run(ids[2]);
    expect((await a.request(`/api/v1/products/${ids[2]}`)).status).toBe(404);
    const all = changesSince(db, 0);
    expect(all.changes.map((c) => c.id)).toEqual(ids.slice(0, 2));
    // One per page: the second page starts after the first id, not after the millisecond.
    const first = changesSince(db, 0, null, 1);
    expect(first.changes.map((c) => c.id)).toEqual([ids[0]]);
    const second = changesSince(db, first.next?.since ?? 0, first.next?.after ?? null, 1);
    expect(second.changes.map((c) => c.id)).toEqual([ids[1]]);
    const page = await json(a.request(`/api/v1/changes?since=${first.next?.since}&after=${first.next?.after}`));
    expect(page.changes.map((c: { id: string }) => c.id)).toEqual([ids[1]]);
    expect(page.next).toBeNull();
  });

  it('limits searches per visitor address', async () => {
    const { app: a } = app(2);
    const go = (peer: string) => a.request('/api/v1/products?q=hopper', { headers: { 'x-test-peer': peer } });
    expect((await go('a')).status).toBe(200);
    expect((await go('a')).status).toBe(200);
    expect((await go('a')).status).toBe(429);
    expect((await go('b')).status).toBe(200);
  });

  it('hides a withdrawn product with no replacement from the API (Codex review #24)', async () => {
    const { db, app: a, exportsDir } = app();
    const id = (db.prepare("SELECT id FROM products WHERE catalog_number = '50005840'").get() as { id: string }).id;
    db.prepare("UPDATE products SET status = 'withdrawn', replaced_by = NULL WHERE id = ?").run(id);
    const res = await a.request(`/api/v1/products/${id}`);
    expect(res.status).toBe(410);
    const body = await json(res);
    expect(body.error).toBe('withdrawn');
    expect(body.roadNumber).toBeUndefined();
    // The served export was written before that withdrawal (its rewrite and removal both
    // failed, say): it isn't served until a newer one exists, whatever the clock says
    // (Codex reviews of 92ec5a0 and 9d00418).
    expect(exportIsCurrent(db, join(exportsDir, 'v1'))).toBe(false);
    const stale = await a.request('/exports/v1/manifest.json');
    expect(stale.status).toBe(503);
    expect((await json(stale)).error).toBe('export_unavailable');
    expect(writeExport(db, exportsDir, new Date(0)).withdrawn).toBe(1); // even with an old date
    expect(exportIsCurrent(db, join(exportsDir, 'v1'))).toBe(true);
    expect((await a.request('/exports/v1/manifest.json')).status).toBe(200);
    // Installs still learn it was withdrawn from the changes feed.
    expect((await json(a.request('/api/v1/changes?since=0'))).changes).toContainEqual(
      expect.objectContaining({ id, status: 'withdrawn', replacedBy: null }),
    );
  });

  it('limits export downloads and health checks per address, and streams export files (Codex review #22)', async () => {
    const { app: a } = app(2);
    const go = (path: string, peer = 'a') => a.request(path, { headers: { 'x-test-peer': peer } });
    const first = await go('/exports/v1/manifest.json');
    expect(first.status).toBe(200);
    expect(Number(first.headers.get('content-length'))).toBeGreaterThan(0);
    expect((await json(first)).products).toBe(3);
    expect((await go('/healthz')).status).toBe(200);
    expect((await go('/exports/v1/manifest.json')).status).toBe(429);
    expect((await go('/healthz')).status).toBe(429);
    expect((await go('/healthz', 'b')).status).toBe(200);
    expect((await go('/api/v1/products?q=hopper')).status).toBe(200); // its own budget
  });

  it('backs up the database and keeps a copy that opens', async () => {
    const { db } = app();
    const dir = temp();
    const path = await backupCatalog(db, dir);
    expect(existsSync(path)).toBe(true);
    expect(readdirSync(dir)).toHaveLength(1);
    const copy = openCatalog(path);
    expect(copy.prepare('SELECT count(*) AS n FROM products').get()).toEqual({ n: 3 });
    copy.close();
  });
});

describe('catalog pages', () => {
  const site = (ratePerMinute = 60) => {
    const db = openCatalog(':memory:');
    applyUpload(db, refs, planUpload(db, refs, csv([HEAD, ...ROWS.slice(0, 3)]), options()));
    const app = createCatalogApp({
      db: () => db,
      refs,
      exportsDir: temp(),
      publicUrl: 'https://catalog.example',
      ratePerMinute,
      clientAddress: (req) => req.headers.get('x-test-peer') ?? 'x',
    });
    const page = async (path: string) => {
      const res = await app.request(path);
      return { status: res.status, html: await res.text(), res };
    };
    const id = (catalog: string) =>
      (db.prepare('SELECT id FROM products WHERE catalog_number = ?').get(catalog) as { id: string }).id;
    return { db, page, id };
  };

  it('finds a maker named among the search words, by name, alias or several words', async () => {
    const resolve = (name: string) => refs.resolve('manufacturer', name)?.key ?? null;
    expect(findMakerInWords('walthers hopper', resolve)).toEqual({ maker: 'mfr:walthers', rest: 'hopper' });
    expect(findMakerInWords('micro trains boxcar', resolve)).toEqual({ maker: 'mfr:micro-trains', rest: 'boxcar' });
    expect(findMakerInWords('BNSF hopper', resolve)).toBeNull();
    // The API RailTally calls does the same, and plain word matches still come back.
    const db = openCatalog(':memory:');
    applyUpload(db, refs, planUpload(db, refs, csv([HEAD, ...ROWS.slice(0, 3)]), options()));
    const a = createCatalogApp({
      db: () => db,
      refs,
      exportsDir: temp(),
      publicUrl: 'https://catalog.example',
      ratePerMinute: 60,
      clientAddress: () => 'x',
    });
    expect((await json(a.request('/api/v1/products?q=atlas+unitrack'))).products).toHaveLength(1);
    expect((await json(a.request('/api/v1/products?q=hopper'))).products).toHaveLength(2);
  });

  it('counts the catalog for the home page', () => {
    const { db } = site();
    const s = catalogStats(db);
    expect([s.products, s.manufacturers, s.scales, s.roadNames, s.barcodes]).toEqual([3, 1, 1, 1, 1]);
    expect(s.releaseYears).toEqual({ from: 2024, to: 2024 });
    expect(s.byCategory).toEqual([
      { key: 'rolling_stock', n: 2 },
      { key: 'track', n: 1 },
    ]);
    expect(s.recent).toHaveLength(3);
    const empty = catalogStats(openCatalog(':memory:'));
    expect([empty.products, empty.releaseYears, empty.lastUpdated]).toEqual([0, null, null]);
  });

  it('shows the numbers, names instead of keys, and links to RailTally', async () => {
    const { page } = site();
    const { html, status } = await page('/');
    expect(status).toBe(200);
    expect(html).toContain('<b>3</b><span>Products</span>');
    expect(html).toContain('<b>1</b><span>Manufacturer</span>');
    expect(html).toContain('Atlas <small>3</small>');
    // Every category as a browse tile, with what goes in it; empty ones say so (no bar charts).
    expect(html).toContain('Browse by category');
    expect(html).toContain('<b>Rolling stock</b><small>2</small>');
    expect(html).toContain('<b>Electronics</b><small>none yet</small>');
    expect(html).toContain('Runs or controls the railroad');
    expect(html).not.toContain('class="bar');
    expect(html).toContain('Canadian National');
    expect(html).not.toContain('mfr:atlas<');
    expect(html).toContain('https://github.com/RailTally/railtally');
    expect(html).toContain('https://railtally.com');
    expect(html).toContain('<svg aria-hidden="true"'); // the logo, inline
    // No API instructions or download links on the pages (maintainer, 2026-12-02).
    expect(html).not.toContain('/api/v1/');
    expect(html).not.toContain('/exports/');
    expect(await page('/favicon.svg').then((p) => p.res.headers.get('content-type'))).toBe('image/svg+xml');
  });

  it('searches by words, barcode, maker and category, and escapes what was typed', async () => {
    const { page } = site();
    expect((await page('/search')).html).toContain('Type a catalog number');
    const words = await page('/search?q=hopper');
    expect(words.html).toContain('2 products');
    expect(words.html).toContain('378211');
    expect((await page('/search?q=036000291452')).html).toContain('1 product<');
    expect((await page('/search?maker=mfr%3Aatlas')).html).toContain('3 products');
    const track = await page('/search?category=track');
    expect(track.html).toContain('1 product<');
    expect(track.html).toContain('name="category" value="track"'); // kept for the next search
    expect((await page('/search?category=nonsense')).html).toContain('Type a catalog number'); // ignored
    expect((await page('/search?q=no+such+thing')).html).toContain('Nothing found');
    // A maker's name among the words narrows to that maker (the maintainer, 2026-12-02).
    expect((await page('/search?q=atlas')).html).toContain('3 products');
    expect((await page('/search?q=Atlas+hopper')).html).toContain('2 products');
    expect((await page('/search?q=kato+hopper')).html).toContain('Nothing found'); // no Kato products
    const hostile = await page('/search?q=%3Cscript%3Ealert(1)%3C%2Fscript%3E');
    expect(hostile.html).not.toContain('<script>');
    expect(hostile.html).toContain('&lt;script&gt;');
    expect((await page(`/search?q=${'x'.repeat(201)}`)).status).toBe(400);
  });

  it('shows one product, leads withdrawn ones to their replacement, and hides unpublished ones', async () => {
    const { db, page, id } = site();
    const hopper = id('50005840');
    const one = await page(`/products/${hopper}`);
    expect(one.status).toBe(200);
    expect(one.html).toContain('Cylindrical covered hopper');
    expect(one.html).toContain('March 2024');
    expect(one.html).toContain('$27.95');
    expect(one.html).toContain('036000291452');
    expect(one.html).toContain('Public domain');
    expect(one.html).toContain('<b>Product data from Atlas</b>'); // CC0 makers are credited too
    expect(one.html).not.toContain('/api/v1/'); // the API isn't advertised (2026-12-02)
    const other = id('50005841');
    db.prepare("UPDATE products SET status = 'withdrawn', replaced_by = ? WHERE id = ?").run(hopper, other);
    const moved = await page(`/products/${other}`);
    expect(moved.status).toBe(301);
    expect(moved.res.headers.get('location')).toBe(`/products/${hopper}`);
    // Withdrawn with no replacement: none of its facts stay public (Codex review #24).
    const third = id('20-000');
    db.prepare("UPDATE products SET status = 'withdrawn', replaced_by = NULL WHERE id = ?").run(third);
    const gone = await page(`/products/${third}`);
    expect(gone.status).toBe(410);
    expect(gone.html).toContain('withdrawn');
    expect(gone.html).not.toContain('Unitrack');
    db.prepare("UPDATE products SET status = 'needs_reference' WHERE id = ?").run(hopper);
    expect((await page(`/products/${hopper}`)).status).toBe(404);
    expect((await page('/products/not-an-id')).status).toBe(404);
  });

  it('limits search and product pages per visitor address', async () => {
    const { page } = site(2);
    expect((await page('/search?q=a')).status).toBe(200);
    expect((await page('/search?q=b')).status).toBe(200);
    expect((await page('/search?q=c')).status).toBe(429);
    expect((await page('/')).status).toBe(200); // the home page isn't counted
  });

  it('send a policy that allows no scripts', async () => {
    const db = openCatalog(':memory:');
    const a = createCatalogApp({
      db: () => db,
      exportsDir: temp(),
      publicUrl: 'https://catalog.example',
      ratePerMinute: 10,
      clientAddress: () => 'x',
    });
    const csp = (await a.request('/')).headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('script-src');
  });
});

describe('pack contents in an upload (§13 2026-12-11, T7)', () => {
  const C_HEAD = ['category', 'catalog_number', 'name', 'scale', 'pieces_per_pack', 'contents'];
  const kato = (extra: Partial<UploadOptions> = {}) =>
    options({ manufacturerKey: 'mfr:kato', fileName: 'kato.csv', ...extra });

  it('lists what a variety pack holds, by catalog number, and publishes it', () => {
    const db = openCatalog(':memory:');
    const plan = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['track', '20-091', 'Unitrack variety set', 'N', '1', '20-000 x4; 20-020 x2'],
        ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
        ['track', '20-020', 'Straight 124 mm', 'N', '4', ''],
      ]),
      kato(),
    );
    expect(plan.problems).toEqual([]);
    applyUpload(db, refs, plan);
    const [pack] = searchProducts(db, { catalog: '20-091' });
    const full = getProduct(db, pack?.id ?? '');
    expect(full?.contents.map((c) => [c.catalogNumber, c.quantity])).toEqual([
      ['20-000', 4],
      ['20-020', 2],
    ]);
    // The same sheet again changes nothing; a changed count is a change.
    const again = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['track', '20-091', 'Unitrack variety set', 'N', '1', '20-000 x4; 20-020 x3'],
        ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
        ['track', '20-020', 'Straight 124 mm', 'N', '4', ''],
      ]),
      kato(),
    );
    expect(again.changed.map((e) => e.catalogNumber)).toEqual(['20-091']);
    expect(again.unchanged).toHaveLength(2);
  });

  it('refuses contents it cannot find, the product itself, non-track in track, and a pack size', () => {
    const db = openCatalog(':memory:');
    const plan = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['track', '20-091', 'Variety', 'N', '1', '20-999'],
        ['track', '20-092', 'Variety', 'N', '1', '20-092'],
        ['track', '20-093', 'Variety', 'N', '1', '10-001'],
        ['track', '20-094', 'Variety', 'N', '4', '20-000 x2'],
        ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
        ['locomotive', '10-001', 'Some loco', 'N', '', ''],
      ]),
      kato(),
    );
    const messages = plan.problems.map((p) => p.message).join(' | ');
    expect(messages).toMatch(/"20-999" isn't in this file or the catalog/);
    expect(messages).toMatch(/is the product itself/);
    expect(messages).toMatch(/won't be track/);
    expect(messages).toMatch(/1 piece per pack/);
  });

  it('the API sends a pack with its published pieces (review of e8757bb)', async () => {
    const db = openCatalog(':memory:');
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          C_HEAD,
          ['track', '20-091', 'Unitrack variety set', 'N', '1', '20-000 x4'],
          ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
        ]),
        kato(),
      ),
    );
    const [pack] = searchProducts(db, { catalog: '20-091' });
    const app = createCatalogApp({
      db: () => db,
      exportsDir: temp(),
      publicUrl: 'https://catalog.example',
      ratePerMinute: 60,
      clientAddress: () => 'x',
    });
    const got = await json(app.request(`/api/v1/products/${pack?.id}`));
    expect(got.pieces.map((p: { catalogNumber: string }) => p.catalogNumber)).toEqual(['20-000']);
  });

  it('a pack never shows a piece that was withdrawn (Codex review of 0629626)', () => {
    const db = openCatalog(':memory:');
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          C_HEAD,
          ['track', '20-091', 'Unitrack variety set', 'N', '1', '20-000 x4; 20-020 x2'],
          ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
          ['track', '20-020', 'Straight 124 mm', 'N', '4', ''],
        ]),
        kato(),
      ),
    );
    const [piece] = searchProducts(db, { catalog: '20-020' });
    expect(withdrawProduct(db, piece?.id ?? '', null, 'test', 'tester')).toEqual({ ok: true });
    const [pack] = searchProducts(db, { catalog: '20-091' });
    expect(pack?.contents.map((c) => c.catalogNumber)).toEqual(['20-000']);
    // The pack changed with it, so the change feed lists it (review of e8757bb).
    expect(pack?.revision).toBe(2);
  });

  it('refuses contents that lead back to the pack, in the file or through stored links (K5)', () => {
    const db = openCatalog(':memory:');
    const inFile = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['track', '20-091', 'Variety A', 'N', '1', '20-092'],
        ['track', '20-092', 'Variety B', 'N', '1', '20-091'],
        ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
      ]),
      kato(),
    );
    expect(inFile.problems.filter((p) => /lead back/.test(p.message)).map((p) => p.line)).toEqual([2, 3]);
    expect(inFile.rows.map((r) => r.fields.catalog_number)).toEqual(['20-000']);

    // A pack inside a pack stored before they were refused (K1): links the file doesn't replace
    // still count.
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          C_HEAD,
          ['track', '20-091', 'Variety A', 'N', '1', '20-000 x2'],
          ['track', '20-092', 'Variety B', 'N', '1', '20-000 x2'],
          ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
        ]),
        kato(),
      ),
    );
    legacyNest(db, '20-091', '20-092');
    const later = planUpload(db, refs, csv([C_HEAD, ['track', '20-092', 'Variety B', 'N', '1', '20-091']]), kato());
    expect(later.problems.map((p) => p.message)).toContain(
      'contents lead back to this product (a pack can’t hold itself)',
    );
    expect(later.rows).toHaveLength(0);
    // Giving 20-091 new contents in the same file breaks the old link: no loop (but still a pack
    // inside a pack, refused for that).
    const both = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['track', '20-092', 'Variety B', 'N', '1', '20-091'],
        ['track', '20-091', 'Variety A', 'N', '1', '20-000 x3'],
      ]),
      kato(),
    );
    expect(both.problems.map((p) => p.message)).toEqual([NO_PACKS_IN_PACKS]);
  });

  it('refuses packs inside packs, in the file, against stored packs and from a stored holder (K1)', () => {
    const db = openCatalog(':memory:');
    const inFile = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['track', '20-900', 'Big set', 'N', '1', '20-091 x1'],
        ['track', '20-091', 'Variety set', 'N', '1', '20-000 x4'],
        ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
      ]),
      kato(),
    );
    expect(inFile.problems).toEqual([{ line: 2, message: NO_PACKS_IN_PACKS }]);
    applyUpload(db, refs, inFile);
    expect(searchProducts(db, { catalog: '20-900' })).toHaveLength(0);
    // A stored pack can't go inside a new one.
    const onStored = planUpload(db, refs, csv([C_HEAD, ['track', '20-900', 'Big set', 'N', '1', '20-091']]), kato());
    expect(onStored.problems.map((p) => p.message)).toEqual([NO_PACKS_IN_PACKS]);
    // A piece a stored pack holds can't take contents of its own...
    applyUpload(db, refs, planUpload(db, refs, csv([C_HEAD, ['track', '20-020', 'Straight', 'N', '4', '']]), kato()));
    const pieceGrows = planUpload(db, refs, csv([C_HEAD, ['track', '20-000', 'Straight', 'N', '1', '20-020']]), kato());
    expect(pieceGrows.problems.map((p) => p.message)).toEqual([NO_PACKS_IN_PACKS]);
    // ...unless the same file takes it out of that pack.
    const moved = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['track', '20-091', 'Variety set', 'N', '1', '20-020 x4'],
        ['accessory', '20-000', 'Straight', 'N', '1', '20-030'],
        ['accessory', '20-030', 'Joiner', 'N', '1', ''],
      ]),
      kato(),
    );
    expect(moved.problems).toEqual([]);
  });

  it('a pack holding only unlinked pieces still can’t go inside another pack (H4)', () => {
    const db = openCatalog(':memory:');
    applyUpload(db, refs, planUpload(db, refs, csv([C_HEAD, ['track', '20-091', 'Variety', 'N', '1', '']]), kato()));
    const [pack] = searchProducts(db, { catalog: '20-091' });
    db.prepare(
      "INSERT INTO product_contents (id, parent_id, child_id, name, quantity) VALUES ('unlinked', ?, NULL, 'Rerailer', 1)",
    ).run(pack?.id);
    const plan = planUpload(db, refs, csv([C_HEAD, ['track', '20-900', 'Big set', 'N', '1', '20-091']]), kato());
    expect(plan.problems.map((p) => p.message)).toEqual([NO_PACKS_IN_PACKS]);
  });

  it('a pack left out for a bad piece keeps its stored links, which the other checks see (F1)', () => {
    const db = openCatalog(':memory:');
    const stored = () =>
      applyUpload(
        db,
        refs,
        planUpload(
          db,
          refs,
          csv([
            C_HEAD,
            ['track', '20-091', 'Variety', 'N', '1', '20-000 x4'],
            ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
            ['track', '20-030', 'Joiner', 'N', '1', ''],
          ]),
          kato(),
        ),
      );
    stored();
    // 20-091 would hold the bad 20-020 instead, so it's left out and still holds 20-000.
    const nested = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['track', '20-091', 'Variety', 'N', '1', '20-020 x4'],
        ['track', '20-020', 'Bad row', 'N', 'four', ''],
        ['track', '20-000', 'Straight 248 mm', 'N', '1', '20-030'],
      ]),
      kato(),
    );
    expect(nested.problems.map((p) => p.message)).toContain(NO_PACKS_IN_PACKS);
    expect(nested.rows).toHaveLength(0);
    applyUpload(db, refs, nested);
    expect(searchProducts(db, { catalog: '20-000' })[0]?.contents).toEqual([]);

    const recategorised = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['track', '20-091', 'Variety', 'N', '1', '20-020 x4'],
        ['track', '20-020', 'Bad row', 'N', 'four', ''],
        ['locomotive', '20-000', 'Now a loco', 'N', '', ''],
      ]),
      kato(),
    );
    expect(recategorised.problems.map((p) => p.message)).toContain('track pack 20-091 holds it, so it stays track');
    expect(recategorised.rows).toHaveLength(0);
    applyUpload(db, refs, recategorised);
    expect(searchProducts(db, { catalog: '20-000' })[0]?.category).toBe('track');
  });

  it('a pack whose piece row is refused at Publish is left out, not the whole upload (V1)', () => {
    const db = openCatalog(':memory:');
    const terms = (credit: string) => kato({ licence: 'CC-BY-4.0', credit });
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          C_HEAD,
          ['track', '20-860', 'Track set', 'N', '1', '20-010 x4'],
          ['track', '20-010', 'Straight 186 mm', 'N', '4', ''],
          ['accessory', '24-818', 'Terminal Unijoiner', 'N', '1', ''],
        ]),
        terms('Kato'),
      ),
    );
    const plan = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['track', '20-860', 'Track set', 'N', '1', '24-818 x2'],
        ['track', '24-818', 'Terminal Unijoiner', 'N', '1', ''],
      ]),
      terms('Kato 2'),
    );
    expect(plan.problems).toEqual([]);
    // Between the dry run and Publish, 24-818 gains a fact this file has no column for, so its
    // row is refused for other terms and it stays an accessory.
    db.prepare("UPDATE products SET paint_scheme = 'Grey' WHERE catalog_number = '24-818'").run();
    expect(() => applyUpload(db, refs, plan)).not.toThrow();
    const [pack] = searchProducts(db, { catalog: '20-860' });
    expect(pack?.contents.map((c) => c.catalogNumber)).toEqual(['20-010']);
    expect(pack?.credit).toBe('Kato');
  });

  it('a piece a stored track pack holds stays track, in a file without contents (V2)', () => {
    const db = openCatalog(':memory:');
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          C_HEAD,
          ['track', '20-860', 'Track set', 'N', '1', '20-010 x4'],
          ['track', '20-010', 'Straight 186 mm', 'N', '4', ''],
        ]),
        kato(),
      ),
    );
    const plan = planUpload(
      db,
      refs,
      csv([
        ['category', 'catalog_number', 'name'],
        ['rolling_stock', '20-010', 'Not track'],
      ]),
      kato(),
    );
    expect(plan.problems.map((p) => p.message)).toEqual(['track pack 20-860 holds it, so it stays track']);
  });

  it('a withdrawn piece no longer counts as a stored pack’s contents (V4)', () => {
    const db = openCatalog(':memory:');
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          C_HEAD,
          ['track', '20-860', 'Track set', 'N', '1', '20-010 x4'],
          ['track', '20-010', 'Straight 186 mm', 'N', '4', ''],
        ]),
        kato(),
      ),
    );
    const [piece] = searchProducts(db, { catalog: '20-010' });
    expect(withdrawProduct(db, piece?.id ?? '', null, 'test', 'tester')).toEqual({ ok: true });
    const plan = planUpload(
      db,
      refs,
      csv([
        ['category', 'catalog_number', 'name', 'pieces_per_pack'],
        ['track', '20-860', 'Track set', '4'],
      ]),
      kato(),
    );
    expect(plan.problems).toEqual([]);
  });

  it('never links a non-track product when the track row for that number is left out (K2)', () => {
    const db = openCatalog(':memory:');
    applyUpload(db, refs, planUpload(db, refs, csv([C_HEAD, ['locomotive', '20-000', 'A loco', 'N', '', '']]), kato()));
    const plan = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['track', '20-091', 'Variety', 'N', '1', '20-000 x4'],
        ['track', '20-000', 'Bad row', 'N', 'four', ''],
      ]),
      kato(),
    );
    expect(plan.rows).toHaveLength(0);
    applyUpload(db, refs, plan);
    expect(searchProducts(db, { catalog: '20-091' })).toHaveLength(0);
  });

  it('keeps a stored track pack whole: admin edits and uploads can’t break it (K6)', () => {
    const db = openCatalog(':memory:');
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          C_HEAD,
          ['track', '20-091', 'Variety', 'N', '1', '20-000 x4'],
          ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
        ]),
        kato(),
      ),
    );
    const [pack] = searchProducts(db, { catalog: '20-091' });
    const [piece] = searchProducts(db, { catalog: '20-000' });
    const form = (p: typeof pack, extra: Partial<ProductEdit>): ProductEdit => ({
      category: p?.category ?? '',
      catalogNumber: p?.catalogNumber ?? '',
      name: p?.name ?? '',
      scale: 'N',
      roadName: '',
      roadNumber: '',
      reportingMark: '',
      paintScheme: '',
      carType: '',
      prototypeModel: '',
      productLine: '',
      trackSystem: '',
      piecesPerPack: String(p?.piecesPerPack ?? 1),
      isKit: false,
      discontinued: false,
      ...extra,
    });
    const packEdit = updateProduct(db, refs, pack?.id ?? '', form(pack, { piecesPerPack: '4' }), 'tester');
    expect(packEdit.ok ? [] : packEdit.problems).toEqual([
      'A track pack with contents has 1 piece per pack (its pieces are in contents).',
    ]);
    const pieceEdit = updateProduct(db, refs, piece?.id ?? '', form(piece, { category: 'locomotive' }), 'tester');
    expect(pieceEdit.ok ? [] : pieceEdit.problems).toEqual(['Track pack 20-091 holds it, so it stays track.']);
    // The same through an upload, unless the file gives the pack new contents.
    const moved = planUpload(db, refs, csv([C_HEAD, ['locomotive', '20-000', 'Now a loco', 'N', '', '']]), kato());
    expect(moved.problems.map((p) => p.message)).toEqual(['track pack 20-091 holds it, so it stays track']);
    expect(moved.rows).toHaveLength(0);
    const both = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['locomotive', '20-000', 'Now a loco', 'N', '', ''],
        ['track', '20-091', 'Variety', 'N', '1', '20-020 x4'],
        ['track', '20-020', 'Straight 124 mm', 'N', '4', ''],
      ]),
      kato(),
    );
    expect(both.problems).toEqual([]);
  });

  it('a pack naming a row that has problems is left out too, keeping what it held', () => {
    const db = openCatalog(':memory:');
    const first = [
      C_HEAD,
      ['track', '20-091', 'Unitrack variety set', 'N', '1', '20-000 x4'],
      ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
    ];
    applyUpload(db, refs, planUpload(db, refs, csv(first), kato()));
    const plan = planUpload(
      db,
      refs,
      csv([
        C_HEAD,
        ['track', '20-091', 'Unitrack variety set', 'N', '1', '20-000 x4; 20-030 x2'],
        ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
        ['track', '20-030', 'Bad row', 'N', 'four', ''],
      ]),
      kato(),
    );
    expect(plan.problems.map((p) => p.line).sort()).toEqual([2, 4]);
    expect(plan.rows.map((r) => r.fields.catalog_number)).toEqual(['20-000']);
    applyUpload(db, refs, plan);
    const [pack] = searchProducts(db, { catalog: '20-091' });
    expect(pack?.contents.map((c) => [c.catalogNumber, c.quantity])).toEqual([['20-000', 4]]);
  });

  it('a change to a piece reaches packs holding packs that hold it (review of e01f8c0)', () => {
    const db = openCatalog(':memory:');
    applyUpload(
      db,
      refs,
      planUpload(
        db,
        refs,
        csv([
          C_HEAD,
          ['track', '20-900', 'Big set', 'N', '1', '20-020 x1'],
          ['track', '20-091', 'Variety set', 'N', '1', '20-000 x4'],
          ['track', '20-000', 'Straight 248 mm', 'N', '4', ''],
          ['track', '20-020', 'Straight 124 mm', 'N', '4', ''],
        ]),
        kato(),
      ),
    );
    // Stored before packs inside packs were refused (K1): such links can still be there.
    legacyNest(db, '20-900', '20-091');
    const [piece] = searchProducts(db, { catalog: '20-000' });
    withdrawProduct(db, piece?.id ?? '', null, 'test', 'tester');
    expect(searchProducts(db, { catalog: '20-091' })[0]?.revision).toBe(2);
    expect(searchProducts(db, { catalog: '20-900' })[0]?.revision).toBe(2);
  });
});
