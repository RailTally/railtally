import { externalRefs } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyJmriRosterImport,
  createItem,
  createProduct,
  createReference,
  getItem,
  type JmriRosterImportEntry,
  planJmriRosterImport,
  recordSale,
  undoImport,
  updateItem,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const entry = (over: Partial<JmriRosterImportEntry> & { id: string }): JmriRosterImportEntry => ({
  fileName: `${over.id}.xml`,
  roadName: 'Norfolk Southern',
  roadNumber: null,
  mfg: 'Atlas',
  model: 'EMD GP40-2',
  owner: 'Sample Owner',
  comment: null,
  dccAddress: null,
  longAddress: null,
  decoderFamily: 'ESU LokSound 5',
  decoderModel: 'LokSound 5 nano DCC',
  decoderManufacturerId: 151,
  functionLabels: { F0: 'Lights', F2: 'Horn' },
  rosterGroups: [],
  attributes: {},
  dateUpdated: '2025-11-26T20:54:52.651+00:00',
  extra: { protocol: 'dcc_long' },
  ...over,
});

function world() {
  const t = setup();
  const n = createReference(t.db, t.ctx, 'scale', { name: 'N', ratio: 160, gaugeMm: 9 });
  const ns = createReference(t.db, t.ctx, 'road_name', {
    name: 'Norfolk Southern',
    reportingMark: 'NS',
    kind: 'class1',
  });
  const atlas = createReference(t.db, t.ctx, 'manufacturer', { name: 'Atlas' });
  const ls5 = createReference(t.db, t.ctx, 'decoder_model', {
    name: 'ESU LokSound 5',
    aliases: ['LokSound 5'],
    attributes: { sound: true },
  });
  const { product } = createProduct(t.db, t.ctx, {
    category: 'locomotive',
    name: 'EMD GP40-2',
    manufacturerId: atlas.id,
    scaleId: n.id,
  });
  const loco = (number: string, extra: Record<string, unknown> = {}) =>
    createItem(t.db, t.ctx, {
      productId: product.id,
      status: 'owned',
      currentRoadNameId: ns.id,
      currentRoadNumber: number,
      ...extra,
    });
  const links = () => t.db.select().from(externalRefs).where(eq(externalRefs.collectionId, t.collectionId)).all();
  return { ...t, n, ns, atlas, ls5, product, loco, links };
}

describe('DecoderPro roster import', () => {
  it('plans DCC updates for matches and new items for the rest, changing nothing yet', () => {
    const { db, collectionId, loco, ls5, links } = world();
    const a = loco('3052', { locomotive: { longAddress: 1234, functionLabels: { F0: 'Headlight' } } });
    const plan = planJmriRosterImport(db, collectionId, [
      entry({ id: 'NS-3052', roadNumber: '3052', dccAddress: 3052, longAddress: true }),
      entry({
        id: 'USN-100',
        roadName: 'United States Navy',
        roadNumber: '100',
        mfg: 'Broadway Limited',
        model: 'EMD SD40-2',
        decoderFamily: 'Paragon 4',
      }),
    ]);
    expect(plan.counts).toMatchObject({ entries: 2, update: 1, create: 1, skip: 0 });
    expect(plan.needsScale).toBe(true);
    const [upd, created] = plan.rows;
    expect(upd).toMatchObject({ action: 'update', item: { id: a.id } });
    expect(upd?.changes.map((c) => [c.label, c.before, c.after])).toEqual([
      ['Long address', '1234', '3052'],
      ['Decoder', null, 'ESU LokSound 5'],
      ['DCC', null, 'DCC with sound'],
      ['Function labels', 'F0 Headlight', 'F0 Lights, F2 Horn'],
    ]);
    expect(created).toMatchObject({
      action: 'create',
      creates: {
        manufacturer: { name: 'Broadway Limited', isNew: true },
        roadName: { name: 'United States Navy', isNew: true },
        product: 'EMD SD40-2',
        decoder: null,
      },
    });
    expect(created?.warnings[0]).toMatch(/Paragon 4.*isn't in your decoder list/);
    expect(getItem(db, collectionId, a.id).locomotive?.longAddress).toBe(1234);
    expect(links()).toHaveLength(0);
    expect(ls5.id).toBeTruthy();
  });

  it('applies: updates DCC details only, creates new locos with links, then undoes it all', () => {
    const { db, ctx, collectionId, loco, n, ls5, product, links } = world();
    const a = loco('3052', { notes: 'Mine', locomotive: { longAddress: 1234 } });
    const entries = [
      entry({ id: 'NS-3052', roadNumber: '3052', dccAddress: 3052, longAddress: true, comment: 'from JMRI' }),
      entry({ id: 'NS-6327', roadNumber: '6327', dccAddress: 6327, longAddress: true }),
      entry({ id: 'NS-6920', roadNumber: '6920', dccAddress: 20, longAddress: false }),
    ];
    expect(() => applyJmriRosterImport(db, ctx, entries)).toThrow(/Pick the scale/);
    const { batch, plan } = applyJmriRosterImport(db, ctx, entries, { scaleId: n.id, sourceFilename: 'roster.xml' });
    expect(plan.counts).toMatchObject({ update: 1, create: 2 });

    const after = getItem(db, collectionId, a.id);
    expect(after.locomotive).toMatchObject({ longAddress: 3052, decoderModelId: ls5.id, dccStatus: 'dcc_sound' });
    expect(after.notes).toBe('Mine'); // RailTally's own fields stay
    const all = links();
    expect(all.map((l) => l.externalId).sort()).toEqual(['NS-3052', 'NS-6327', 'NS-6920']);
    const link = all.find((l) => l.externalId === 'NS-3052');
    expect(link).toMatchObject({ targetId: a.id, system: 'jmri_roster' });
    expect(link?.extra).toMatchObject({
      owner: 'Sample Owner',
      decoderModel: 'LokSound 5 nano DCC',
      jmri: { protocol: 'dcc_long' },
    });
    expect(JSON.stringify(link?.extra)).not.toMatch(/CVvalue/);

    // New locos share the existing GP40-2 product and get JMRI's details.
    const created = all.filter((l) => l.externalId !== 'NS-3052').map((l) => getItem(db, collectionId, l.targetId));
    expect(created.map((i) => i.productId)).toEqual([product.id, product.id]);
    expect(created.find((i) => i.currentRoadNumber === '6920')?.locomotive).toMatchObject({ shortAddress: 20 });

    // A second import of the same roster updates nothing and makes no duplicates.
    const again = planJmriRosterImport(db, collectionId, entries);
    expect(again.counts).toMatchObject({ update: 3, create: 0, changes: 0 });

    undoImport(db, ctx, batch.id);
    expect(getItem(db, collectionId, a.id).locomotive).toMatchObject({
      longAddress: 1234,
      decoderModelId: null,
      dccStatus: null,
    });
    expect(links()).toHaveLength(0);
    for (const c of created) expect(getItem(db, collectionId, c.id).deletedAt).not.toBeNull();
    expect(getItem(db, collectionId, a.id).deletedAt).toBeNull();
  });

  it('skips ambiguous locos unless the person picks one, and refuses picks that are not offered', () => {
    const { db, ctx, collectionId, loco, n, links } = world();
    const a = loco('8705', { locomotive: { longAddress: 1 } });
    const b = loco('8705', { locomotive: { longAddress: 2 } });
    const entries = [entry({ id: 'NS-8705', roadNumber: '8705', dccAddress: 8705, longAddress: true })];
    const plan = planJmriRosterImport(db, collectionId, entries);
    expect(plan.rows[0]).toMatchObject({ action: 'skip', match: { kind: 'ambiguous' } });
    expect(plan.rows[0]?.candidates.map((c) => c.id)).toEqual([a.id, b.id]);
    expect(() => applyJmriRosterImport(db, ctx, entries, { scaleId: n.id })).toThrow(/every loco is skipped/);
    expect(() =>
      planJmriRosterImport(db, collectionId, entries, { choices: { 'NS-8705': { itemId: 'nope' } } }),
    ).toThrow(/isn't one of the choices/);
    applyJmriRosterImport(db, ctx, entries, { choices: { 'NS-8705': { itemId: b.id } } });
    expect(getItem(db, collectionId, b.id).locomotive?.longAddress).toBe(8705);
    expect(getItem(db, collectionId, a.id).locomotive?.longAddress).toBe(1);
    expect(links()[0]).toMatchObject({ externalId: 'NS-8705', targetId: b.id });
  });

  it('a roster import sent again adds the loco once (Codex adversarial review 2026-12-09, batch 5)', () => {
    const { db, ctx, collectionId, n, links } = world();
    const entries = [entry({ id: 'NS-6327', roadNumber: '6327', dccAddress: 6327, longAddress: true })];
    const opts = { scaleId: n.id, choices: { 'NS-6327': 'new' as const } };
    const request = { id: '0190a0b0-0000-7000-8000-0000000000c2', fingerprint: 'f' };
    const first = applyJmriRosterImport(db, ctx, entries, { ...opts, request });
    const again = applyJmriRosterImport(db, ctx, entries, { ...opts, request });
    expect(again.batch.id).toBe(first.batch.id);
    expect(again.plan.counts).toMatchObject({ create: 1 });
    expect(again.plan.counts).toEqual(first.plan.counts);
    expect(links()).toHaveLength(1);
    expect(() =>
      applyJmriRosterImport(db, ctx, entries, { ...opts, request: { ...request, id: crypto.randomUUID() } }),
    ).toThrow(/already linked/);
    expect(links()).toHaveLength(1);
    expect(planJmriRosterImport(db, collectionId, entries).rows[0]?.match.kind).toBe('linked');
  });

  it('moves the link when a renamed JMRI entry is picked for its loco, and Undo moves it back', () => {
    const { db, ctx, collectionId, loco, n, links } = world();
    const a = loco('3052');
    const first = applyJmriRosterImport(db, ctx, [entry({ id: 'NS-3052', roadNumber: '3052' })], { scaleId: n.id });
    const renamed = [entry({ id: 'GP40-3052', roadNumber: '3052' })];
    const plan = planJmriRosterImport(db, collectionId, renamed);
    expect(plan.rows[0]).toMatchObject({ action: 'skip', match: { kind: 'ambiguous', reason: 'linked_elsewhere' } });
    const second = applyJmriRosterImport(db, ctx, renamed, { choices: { 'GP40-3052': { itemId: a.id } } });
    expect(links().map((l) => [l.externalId, l.targetId])).toEqual([['GP40-3052', a.id]]);
    undoImport(db, ctx, second.batch.id);
    expect(links().map((l) => [l.externalId, l.targetId])).toEqual([['NS-3052', a.id]]);
    expect(first.batch.id).toBeTruthy();
  });

  it('leaves labels alone when JMRI has none, and keeps a sound status for a plain decoder', () => {
    const { db, collectionId, ctx, loco } = world();
    createReference(db, ctx, 'decoder_model', { name: 'Digitrax mobile decoders', attributes: { sound: false } });
    const a = loco('701', { locomotive: { dccStatus: 'dcc_sound', functionLabels: { F0: 'Light' } } });
    const plan = planJmriRosterImport(db, collectionId, [
      entry({ id: 'NS-701', roadNumber: '701', functionLabels: {}, decoderFamily: 'Digitrax mobile decoders' }),
    ]);
    expect(plan.rows[0]?.changes.map((c) => c.label)).toEqual(['Decoder']);
    expect(plan.rows[0]?.item?.id).toBe(a.id);
  });
});

describe('undoing a roster import later (L2 review C4)', () => {
  it("keeps a new loco's link when the loco stays, and fields changed since", () => {
    const { db, ctx, collectionId, loco, n, links } = world();
    const a = loco('3052', { locomotive: { longAddress: 1234 } });
    const { batch } = applyJmriRosterImport(
      db,
      ctx,
      [
        entry({ id: 'NS-3052', roadNumber: '3052', dccAddress: 3052, longAddress: true }),
        entry({ id: 'NS-6327', roadNumber: '6327', dccAddress: 6327, longAddress: true }),
      ],
      { scaleId: n.id },
    );
    const created = links().find((l) => l.externalId === 'NS-6327')?.targetId as string;
    // The new loco is sold since, so Undo keeps it; its link must stay with it.
    recordSale(db, ctx, { orderedOn: '2026-11-30', lines: [{ itemId: created, priceMinor: 9000 }] });
    // And the matched loco's address was corrected by hand.
    const now = getItem(db, collectionId, a.id);
    updateItem(db, ctx, a.id, { version: now.version, locomotive: { longAddress: 3053 } });

    const result = undoImport(db, ctx, batch.id);
    expect(result.kept.map((k) => k.id).sort()).toEqual([a.id, created].sort());
    expect(links().map((l) => [l.externalId, l.targetId])).toEqual([['NS-6327', created]]);
    const after = getItem(db, collectionId, a.id).locomotive;
    expect(after?.longAddress).toBe(3053); // the hand edit stays
    expect(after?.decoderModelId).toBeNull(); // what nobody touched goes back
  });

  it("doesn't roll back a link a later import changed", () => {
    const { db, ctx, loco, n, links } = world();
    loco('3052');
    applyJmriRosterImport(db, ctx, [entry({ id: 'NS-3052', roadNumber: '3052' })], { scaleId: n.id });
    const second = applyJmriRosterImport(db, ctx, [entry({ id: 'NS-3052', roadNumber: '3052', owner: 'Club' })]);
    const third = applyJmriRosterImport(db, ctx, [entry({ id: 'NS-3052', roadNumber: '3052', owner: 'Me again' })]);
    undoImport(db, ctx, second.batch.id);
    expect(links()[0]?.extra).toMatchObject({ owner: 'Me again' });
    expect(third.batch.id).toBeTruthy();
  });
});
