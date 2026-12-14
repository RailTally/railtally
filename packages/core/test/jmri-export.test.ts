import { externalRefs } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  changeItemStatus,
  createItem,
  createPack,
  createProduct,
  createReference,
  type JmriExportEntry,
  planJmriRosterExport,
  prepareJmriRosterExport,
} from '../src/index.ts';
import { closeAll, setup } from './helpers.ts';

afterEach(closeAll);

const entry = (over: Partial<JmriExportEntry> & { id: string }): JmriExportEntry => ({
  fileName: `${over.id.replace(/-/g, '_')}.xml`,
  roadName: 'Norfolk Southern',
  roadNumber: null,
  mfg: 'Atlas',
  model: 'EMD GP40-2',
  attributes: {},
  ...over,
});

function world() {
  const t = setup();
  const ns = createReference(t.db, t.ctx, 'road_name', {
    name: 'Norfolk Southern Railway',
    aliases: ['Norfolk Southern'],
    reportingMark: 'NS',
    kind: 'class1',
  });
  const atlas = createReference(t.db, t.ctx, 'manufacturer', { name: 'Atlas' });
  const gp40 = createReference(t.db, t.ctx, 'prototype_model', { name: 'EMD GP40-2' });
  const ls5 = createReference(t.db, t.ctx, 'decoder_model', { name: 'ESU LokSound 5' });
  const { product } = createProduct(t.db, t.ctx, {
    category: 'locomotive',
    name: 'GP40-2 Phase II',
    manufacturerId: atlas.id,
    prototypeModelId: gp40.id,
  });
  const loco = (number: string, extra: Record<string, unknown> = {}) =>
    createItem(t.db, t.ctx, {
      productId: product.id,
      status: 'owned',
      currentRoadNameId: ns.id,
      currentRoadNumber: number,
      ...extra,
    });
  const link = (rosterId: string, itemId: string) =>
    t.db
      .insert(externalRefs)
      .values({
        collectionId: t.collectionId,
        system: 'jmri_roster',
        profile: '',
        targetType: 'item',
        targetId: itemId,
        externalId: rosterId,
      })
      .run();
  const links = () => t.db.select().from(externalRefs).where(eq(externalRefs.collectionId, t.collectionId)).all();
  return { ...t, ns, ls5, loco, link, links };
}

describe('export to JMRI', () => {
  it("writes only lettering JMRI doesn't already mean, plus the RailTally ID", () => {
    const { db, collectionId, loco, link } = world();
    const a = loco('3052');
    const b = loco('0911');
    link('NS-3052', a.id);
    link('NS-911', b.id);
    const plan = planJmriRosterExport(db, collectionId, [
      // "Norfolk Southern" is an alias of the road and the model is the same: only the tag is new.
      entry({ id: 'NS-3052', roadNumber: '3052' }),
      // Number lost its leading zero in JMRI, and the maker is someone else.
      entry({ id: 'NS-911', roadNumber: '911', mfg: 'Kato', attributes: { RailTally: b.id } }),
    ]);
    expect(plan.unchanged).toBe(0);
    expect(plan.updates.map((u) => [u.rosterId, u.attrs, u.railtallyId])).toEqual([
      ['NS-3052', {}, a.id],
      ['NS-911', { roadNumber: '0911', mfg: 'Atlas' }, null],
    ]);
    expect(plan.updates[1]?.changes.map((c) => `${c.label}: ${c.before} → ${c.after}`)).toEqual([
      'Road number: 911 → 0911',
      'Maker: Kato → Atlas',
    ]);
  });

  it('offers owned locos JMRI lacks, DCC ones ticked, with unique roster IDs and links', () => {
    const { db, ctx, collectionId, loco, link, links, ls5 } = world();
    const tagged = loco('3052');
    link('NS-3052', tagged.id);
    const dcc = loco('3052', {
      locomotive: { longAddress: 3052, decoderModelId: ls5.id, functionLabels: { F0: 'Light' } },
    });
    const dc = loco('6920', { locomotive: { dccStatus: 'dc_only' } });
    const entries = [entry({ id: 'NS-3052', roadNumber: '3052', attributes: { RailTally: tagged.id } })];
    const plan = planJmriRosterExport(db, collectionId, entries);
    expect(plan.unchanged).toBe(1);
    expect(plan.newLocos.map((n) => [n.itemId, n.rosterId, n.fileName, n.suggested])).toEqual([
      [dcc.id, 'NS-3052-2', 'NS-3052-2.xml', true],
      [dc.id, 'NS-6920', 'NS-6920.xml', false],
    ]);

    const out = prepareJmriRosterExport(db, ctx, entries);
    expect(out.newLocos).toEqual([
      {
        id: 'NS-3052-2',
        fileName: 'NS-3052-2.xml',
        roadName: 'Norfolk Southern Railway',
        roadNumber: '3052',
        mfg: 'Atlas',
        model: 'EMD GP40-2',
        owner: null,
        dccAddress: 3052,
        longAddress: true,
        decoderFamily: 'ESU LokSound 5',
        functionLabels: { F0: 'Light' },
        railtallyId: dcc.id,
      },
    ]);
    expect(links().find((l) => l.targetId === dcc.id)).toMatchObject({ externalId: 'NS-3052-2', exportSuffix: '-2' });

    // Not copied into JMRI yet: the next export offers it again under the same ID.
    const again = planJmriRosterExport(db, collectionId, entries);
    expect(again.newLocos.find((n) => n.itemId === dcc.id)).toMatchObject({ rosterId: 'NS-3052-2', wasLinked: true });
  });

  it("never offers a new loco another loco's saved ID, or a file already in the folder (Codex adversarial review 2026-12-09, batch 5)", () => {
    const { db, ctx, collectionId, loco, link, links } = world();
    // A's saved ID is NS-100; A isn't in this upload. B would propose NS-100 and sorts first.
    const a = loco('200', { locomotive: { longAddress: 200 } });
    const b = loco('100', { locomotive: { longAddress: 100 } });
    link('NS-100', a.id);
    const entries = [entry({ id: 'NS-1', roadNumber: '1' })];
    const plan = planJmriRosterExport(db, collectionId, entries, { folderFiles: ['ns-100-2.XML'] });
    const byItem = new Map(plan.newLocos.map((n) => [n.itemId, n]));
    expect(byItem.get(a.id)).toMatchObject({ rosterId: 'NS-100', wasLinked: true });
    expect(byItem.get(b.id)?.rosterId).toBe('NS-100-2');
    // A file of that name is in the upload but not in roster.xml: the new one goes beside it.
    expect(byItem.get(b.id)?.fileName).toBe('NS-100-2_2.xml');
    // B alone: A's link stays where it is.
    prepareJmriRosterExport(db, ctx, entries, { include: [b.id], folderFiles: ['ns-100-2.XML'] });
    expect(links().find((l) => l.externalId === 'NS-100')?.targetId).toBe(a.id);

    // Never roster.xml itself (Antigravity review of 3d6ade1).
    const { product: roster } = createProduct(db, ctx, { category: 'locomotive', name: 'Roster' });
    const odd = createItem(db, ctx, { productId: roster.id, status: 'owned' });
    const oddPlan = planJmriRosterExport(db, collectionId, entries);
    expect(oddPlan.newLocos.find((x) => x.itemId === odd.id)?.fileName.toLowerCase()).not.toBe('roster.xml');

    // Deferred: nothing is saved until the download is built (Codex adversarial review of
    // 3d6ade1); an ID taken in the meantime is caught when saving.
    const c = loco('300', { locomotive: { longAddress: 300 } });
    const before = links().length;
    const later = prepareJmriRosterExport(db, ctx, entries, { include: [c.id], deferLinks: true });
    expect(links()).toHaveLength(before);
    link('NS-300', b.id);
    expect(() => later.saveLinks()).toThrow(/already belongs/);
    expect(links().find((l) => l.externalId === 'NS-300')?.targetId).toBe(b.id);
  });

  it('offers the locos inside a set, never the set itself', () => {
    const { db, ctx, collectionId } = world();
    const { product: gp } = createProduct(db, ctx, { category: 'locomotive', name: 'GP7' });
    const { pack, children } = createPack(db, ctx, {
      name: 'Starter set',
      status: 'owned',
      children: [{ productId: gp.id, quantity: 1 }],
    });
    const offered = planJmriRosterExport(db, collectionId, []).newLocos.map((n) => n.itemId);
    expect(offered).toContain(children[0]?.id);
    expect(offered).not.toContain(pack.id);
  });

  it('refuses an empty export and locos that were not offered', () => {
    const { db, ctx, loco, link } = world();
    const a = loco('3052');
    link('NS-3052', a.id);
    const entries = [entry({ id: 'NS-3052', roadNumber: '3052', attributes: { RailTally: a.id } })];
    expect(() => prepareJmriRosterExport(db, ctx, entries)).toThrow(/already matches/);
    expect(() => prepareJmriRosterExport(db, ctx, entries, { include: [a.id] })).toThrow(/can't be added/);
  });
});

describe('sold locos and JMRI (the maintainer, 2026-11-30, L2 review D2)', () => {
  it('keeps a sold loco in sync while JMRI has it, and never adds it back once JMRI drops it', () => {
    const { db, ctx, collectionId, loco, link } = world();
    const sold = loco('3052');
    link('NS-3052', sold.id);
    changeItemStatus(db, ctx, sold.id, { to: 'sold', version: sold.version });
    // Still in JMRI: its lettering is still kept right.
    const still = planJmriRosterExport(db, collectionId, [entry({ id: 'NS-3052', roadNumber: '305' })]);
    expect(still.updates.map((u) => [u.rosterId, u.attrs.roadNumber])).toEqual([['NS-3052', '3052']]);
    // Removed from JMRI: not offered as a loco JMRI lacks.
    const gone = planJmriRosterExport(db, collectionId, [entry({ id: 'NS-9999', roadNumber: '9999' })]);
    expect(gone.newLocos.map((n) => n.itemId)).not.toContain(sold.id);
  });
});
