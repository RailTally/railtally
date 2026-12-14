// Export to JMRI DecoderPro (roadmap 4.5, maintainer picks 2026-11-29). The person uploads a zip
// of their roster folder; the server hands back updated copies to put in a staging folder and
// copy into JMRI with JMRI closed. RailTally never writes into a live JMRI profile.
//
//   - Locos linked to a roster entry: the lettering RailTally owns (road name, number, maker,
//     prototype model) is written where JMRI's text doesn't already mean the same thing, plus a
//     "RailTally" key/value pair holding the item ID. DCC address, decoder, labels and CVs stay
//     as JMRI has them (DecoderPro owns those).
//   - Owned locos with no entry in the uploaded roster can be added as new entries (DCC-equipped
//     ones ticked by default). They get a roster ID from road mark + number, with -2, -3… when
//     that ID is taken, and a link so the next import finds them.
// This module only decides what to write; packages/importers edits and writes the XML.

import type { Db } from '@railtally/db';
import { externalRefs, itemLocomotive, items, products, roadNames } from '@railtally/db/schema';
import { GONE_STATUSES } from '@railtally/shared';
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg, messageText as T } from '../messages.ts';
import { getReference, resolveReference } from '../reference/service.ts';

/** What the export needs from each entry of the uploaded roster.xml. */
export interface JmriExportEntry {
  id: string;
  fileName: string | null;
  roadName: string | null;
  roadNumber: string | null;
  mfg: string | null;
  model: string | null;
  attributes: Record<string, string>;
}

export interface JmriLetteringChange {
  /** Stable name of what changes (roadName, roadNumber, mfg, model, railtally). */
  field: string;
  label: string;
  before: string | null;
  after: string;
}

export interface JmriExportUpdate {
  rosterId: string;
  fileName: string | null;
  itemId: string;
  itemLabel: string;
  attrs: Partial<Record<'roadName' | 'roadNumber' | 'mfg' | 'model', string>>;
  railtallyId: string | null;
  changes: JmriLetteringChange[];
}

export interface JmriExportNew {
  itemId: string;
  label: string;
  rosterId: string;
  fileName: string;
  /** Ticked by default: the loco has DCC (a decoder or an address). */
  suggested: boolean;
  /** Linked before, but its entry isn't in this roster (deleted in JMRI, or never copied in). */
  wasLinked: boolean;
}

export interface JmriExportPlan {
  profile: string;
  updates: JmriExportUpdate[];
  /** Linked locos already matching JMRI. */
  unchanged: number;
  newLocos: JmriExportNew[];
}

/** A new roster entry, in the shape packages/importers writes. */
export interface JmriNewLocoOut {
  id: string;
  fileName: string;
  roadName: string | null;
  roadNumber: string | null;
  mfg: string | null;
  model: string | null;
  owner: string | null;
  dccAddress: number | null;
  longAddress: boolean;
  decoderFamily: string | null;
  functionLabels: Record<string, string>;
  railtallyId: string;
}

const RAILTALLY = 'RailTally';

interface LocoRow {
  id: string;
  name: string | null;
  status: string;
  roadNameId: string | null;
  roadName: string | null;
  mark: string | null;
  roadMark: string | null;
  number: string | null;
  productName: string | null;
  manufacturerId: string | null;
  prototypeModelId: string | null;
  dccStatus: string | null;
  decoderModelId: string | null;
  shortAddress: number | null;
  longAddress: number | null;
  functionLabels: Record<string, string> | null;
}

/**
 * Locos that stay in sync with JMRI while JMRI still has them (the maintainer, 2026-11-30, L2 review D2):
 * owned and preordered ones, and ones that have left (sold, traded…) as long as their JMRI
 * entry is still in the roster. Only owned locos are ever added to JMRI, so a loco removed
 * from JMRI after it was sold doesn't come back.
 */
const SYNCED_STATUSES = ['owned', 'preordered', ...GONE_STATUSES] as const;

function syncedLocos(db: Db, collectionId: string): LocoRow[] {
  return db
    .select({
      id: items.id,
      name: items.name,
      status: items.status,
      roadNameId: items.currentRoadNameId,
      roadName: roadNames.name,
      mark: items.currentReportingMark,
      roadMark: roadNames.reportingMark,
      number: items.currentRoadNumber,
      productName: products.name,
      manufacturerId: products.manufacturerId,
      prototypeModelId: products.prototypeModelId,
      dccStatus: itemLocomotive.dccStatus,
      decoderModelId: itemLocomotive.decoderModelId,
      shortAddress: itemLocomotive.shortAddress,
      longAddress: itemLocomotive.longAddress,
      functionLabels: itemLocomotive.functionLabels,
    })
    .from(items)
    .leftJoin(products, eq(products.id, items.productId))
    .leftJoin(roadNames, eq(roadNames.id, items.currentRoadNameId))
    .leftJoin(itemLocomotive, eq(itemLocomotive.itemId, items.id))
    .where(
      and(
        eq(items.collectionId, collectionId),
        eq(items.category, 'locomotive'),
        inArray(items.status, [...SYNCED_STATUSES]),
        // Packs and sets aren't locos themselves; the locos inside them are.
        ne(items.role, 'pack'),
        isNull(items.deletedAt),
      ),
    )
    .all();
}

const label = (l: LocoRow) => {
  const lettering = [l.mark ?? l.roadMark ?? l.roadName, l.number].filter(Boolean).join(' ');
  return `${lettering ? `${lettering} · ` : ''}${l.name ?? l.productName ?? T('common.unnamedLoco')}`;
};

/** A roster ID JMRI is happy with: letters, digits and - _ . only. */
const idPart = (s: string) =>
  s
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9_.-]/g, '')
    .slice(0, 40);

function proposedId(l: LocoRow): string {
  const road = l.mark ?? l.roadMark ?? l.roadName;
  const base = [road && idPart(road), l.number && idPart(l.number)].filter(Boolean).join('-');
  return base || idPart(l.productName ?? 'Loco') || 'Loco';
}

const fileNameFor = (id: string) => `${id.replace(/[^A-Za-z0-9_-]/g, '_')}.xml`;

function plan(
  db: Db,
  collectionId: string,
  entries: readonly JmriExportEntry[],
  profile: string,
  folderFiles: readonly string[] = [],
) {
  const locos = syncedLocos(db, collectionId);
  const byId = new Map(locos.map((l) => [l.id, l]));
  const refs = db
    .select()
    .from(externalRefs)
    .where(
      and(
        eq(externalRefs.collectionId, collectionId),
        eq(externalRefs.system, 'jmri_roster'),
        eq(externalRefs.profile, profile),
        eq(externalRefs.targetType, 'item'),
      ),
    )
    .all();
  const inRoster = new Map(entries.map((e) => [e.id, e]));

  // Which item each roster entry is: its stored link, else its RailTally pair.
  const itemFor = new Map<string, string>();
  for (const r of refs) if (inRoster.has(r.externalId) && byId.has(r.targetId)) itemFor.set(r.externalId, r.targetId);
  for (const e of entries) {
    const tagged = e.attributes[RAILTALLY];
    if (!itemFor.has(e.id) && tagged && byId.has(tagged) && ![...itemFor.values()].includes(tagged)) {
      itemFor.set(e.id, tagged);
    }
  }

  const updates: JmriExportUpdate[] = [];
  let unchanged = 0;
  for (const e of entries) {
    const itemId = itemFor.get(e.id);
    const l = itemId ? byId.get(itemId) : undefined;
    if (!l) continue;
    const attrs: JmriExportUpdate['attrs'] = {};
    const changes: JmriLetteringChange[] = [];
    const set = (key: keyof JmriExportUpdate['attrs'], text: string, name: string) => {
      attrs[key] = text;
      changes.push({ field: key, label: name, before: e[key] ?? null, after: text });
    };
    if (l.roadNameId && l.roadName) {
      const same = e.roadName && resolveReference(db, collectionId, 'road_name', e.roadName)?.id === l.roadNameId;
      if (!same) set('roadName', l.roadName, T('jmri.label.roadName'));
    }
    if (l.number && l.number.trim() !== (e.roadNumber ?? '').trim())
      set('roadNumber', l.number.trim(), T('jmri.label.roadNumber'));
    if (l.manufacturerId) {
      const same = e.mfg && resolveReference(db, collectionId, 'manufacturer', e.mfg)?.id === l.manufacturerId;
      if (!same)
        set('mfg', getReference(db, collectionId, 'manufacturer', l.manufacturerId).name, T('jmri.label.maker'));
    }
    if (l.prototypeModelId) {
      const same = e.model && resolveReference(db, collectionId, 'prototype_model', e.model)?.id === l.prototypeModelId;
      if (!same)
        set('model', getReference(db, collectionId, 'prototype_model', l.prototypeModelId).name, T('jmri.label.model'));
    }
    const railtallyId = e.attributes[RAILTALLY] === l.id ? null : l.id;
    if (railtallyId)
      changes.push({
        field: 'railtally',
        label: T('jmri.label.railtallyId'),
        before: e.attributes[RAILTALLY] ?? null,
        after: l.id,
      });
    if (changes.length) {
      updates.push({
        rosterId: e.id,
        fileName: e.fileName,
        itemId: l.id,
        itemLabel: label(l),
        attrs,
        railtallyId,
        changes,
      });
    } else unchanged++;
  }

  // Owned locos JMRI doesn't have yet.
  const represented = new Set(itemFor.values());
  // Every ID a saved link holds is its item's, even when that loco comes later in the list, and
  // every file already in the uploaded folder (listed in roster.xml or not) is left alone: a new
  // loco never takes another's ID or overwrites a file (Codex adversarial review 2026-12-09,
  // batch 5).
  const oldLink = new Map(refs.filter((r) => !inRoster.has(r.externalId)).map((r) => [r.targetId, r.externalId]));
  const takenIds = new Set([
    ...entries.map((e) => e.id.toLowerCase()),
    ...[...oldLink.values()].map((id) => id.toLowerCase()),
  ]);
  const takenFiles = new Set(
    // roster.xml itself may sit beside the loco files (Antigravity review of 3d6ade1).
    [...entries.map((e) => e.fileName ?? ''), ...folderFiles, 'roster.xml'].map((f) => f.toLowerCase()).filter(Boolean),
  );
  const newLocos: (JmriExportNew & { suffix: string | null })[] = [];
  for (const l of [...locos].sort((a, b) => label(a).localeCompare(label(b)))) {
    if (represented.has(l.id) || l.status !== 'owned') continue;
    const kept = oldLink.get(l.id);
    let rosterId = kept ?? proposedId(l);
    let suffix: string | null = null;
    if (!kept) {
      for (let n = 2; takenIds.has(rosterId.toLowerCase()); n++) {
        suffix = `-${n}`;
        rosterId = `${proposedId(l)}${suffix}`;
      }
    }

    takenIds.add(rosterId.toLowerCase());
    let fileName = fileNameFor(rosterId);
    for (let n = 2; takenFiles.has(fileName.toLowerCase()); n++) fileName = fileNameFor(`${rosterId}_${n}`);
    takenFiles.add(fileName.toLowerCase());
    newLocos.push({
      itemId: l.id,
      label: label(l),
      rosterId,
      fileName,
      suggested:
        l.dccStatus === 'dcc_installed' ||
        l.dccStatus === 'dcc_sound' ||
        l.longAddress !== null ||
        l.shortAddress !== null,
      wasLinked: Boolean(kept),
      suffix,
    });
  }
  return { updates, unchanged, newLocos, byId, refs };
}

export function planJmriRosterExport(
  db: Db,
  collectionId: string,
  entries: readonly JmriExportEntry[],
  opts: { profile?: string; folderFiles?: readonly string[] } = {},
): JmriExportPlan {
  const profile = (opts.profile ?? '').trim();
  const p = plan(db, collectionId, entries, profile, opts.folderFiles);
  return { profile, updates: p.updates, unchanged: p.unchanged, newLocos: p.newLocos.map(({ suffix: _s, ...n }) => n) };
}

/**
 * Decides the export and records links for the new locos it adds (so the next import of the
 * roster finds them). Returns the edits for existing entries and the new entries to write.
 * `include` lists the new locos to add; null takes the suggested ones.
 */
export function prepareJmriRosterExport(
  db: Db,
  ctx: Context,
  entries: readonly JmriExportEntry[],
  opts: { profile?: string; include?: string[] | null; folderFiles?: readonly string[]; deferLinks?: boolean } = {},
): { plan: JmriExportPlan; newLocos: JmriNewLocoOut[]; saveLinks: () => void } {
  const profile = (opts.profile ?? '').trim();
  const p = plan(db, ctx.collectionId, entries, profile, opts.folderFiles);
  const chosen = opts.include
    ? p.newLocos.filter((n) => (opts.include as string[]).includes(n.itemId))
    : p.newLocos.filter((n) => n.suggested);
  if (opts.include) {
    const offered = new Set(p.newLocos.map((n) => n.itemId));
    const bad = opts.include.find((id) => !offered.has(id));
    if (bad) throw new CoreError('validation_failed', msg('jmri.oneChosenLocosT'));
  }
  if (!p.updates.length && !chosen.length) {
    throw new CoreError('validation_failed', msg('jmri.nothingExportJmriAlready'));
  }

  const name = (kind: 'manufacturer' | 'prototype_model' | 'decoder_model', id: string | null) =>
    id ? getReference(db, ctx.collectionId, kind, id).name : null;
  const out: JmriNewLocoOut[] = chosen.map((n) => {
    const l = p.byId.get(n.itemId) as LocoRow;
    const product = l.productName;
    return {
      id: n.rosterId,
      fileName: n.fileName,
      roadName: l.roadName ?? l.mark,
      roadNumber: l.number,
      mfg: name('manufacturer', l.manufacturerId),
      model: name('prototype_model', l.prototypeModelId) ?? product,
      owner: null,
      dccAddress: l.longAddress ?? l.shortAddress,
      longAddress: l.longAddress !== null,
      decoderFamily: name('decoder_model', l.decoderModelId),
      functionLabels: l.functionLabels ?? {},
      railtallyId: l.id,
    };
  });

  // The links are saved by saveLinks: at once, or (deferLinks) by the caller once the download
  // is built, so a failed export leaves none behind (Codex adversarial review of 3d6ade1). The
  // links are read again inside the transaction, so one taken in the meantime is caught.
  const saveLinks = () => {
    const now = Date.now();
    db.transaction((tx) => {
      const t = tx as unknown as Db;
      const current = t
        .select()
        .from(externalRefs)
        .where(
          and(
            eq(externalRefs.collectionId, ctx.collectionId),
            eq(externalRefs.system, 'jmri_roster'),
            eq(externalRefs.profile, profile),
            eq(externalRefs.targetType, 'item'),
          ),
        )
        .all();
      for (const n of chosen) {
        const existing = current.find((r) => r.externalId === n.rosterId);
        // A saved link is never moved to another loco here (Codex adversarial review, batch 5).
        if (existing && existing.targetId !== n.itemId) {
          throw new CoreError('version_conflict', msg('jmri.rosterIdTaken', { id: n.rosterId }));
        }
        if (existing) {
          t.update(externalRefs)
            .set({ targetId: n.itemId, lastSyncedAt: now, updatedAt: now })
            .where(eq(externalRefs.id, existing.id))
            .run();
          continue;
        }
        // One link per item per roster: an old one with another ID is replaced.
        const stale = current.filter((r) => r.targetId === n.itemId).map((r) => r.id);
        if (stale.length) t.delete(externalRefs).where(inArray(externalRefs.id, stale)).run();
        const ref = t
          .insert(externalRefs)
          .values({
            collectionId: ctx.collectionId,
            system: 'jmri_roster',
            profile,
            targetType: 'item',
            targetId: n.itemId,
            externalId: n.rosterId,
            exportSuffix: n.suffix,
            extra: { fileName: n.fileName, exportedFromRailTally: true },
            lastSyncedAt: now,
          })
          .returning()
          .get();
        writeAudit(t, {
          collectionId: ctx.collectionId,
          actor: ctx.actor,
          action: 'create',
          targetType: 'external_ref',
          targetId: ref.id,
          changes: { system: [null, 'jmri_roster'], externalId: [null, n.rosterId] },
        });
      }
    });
  };
  if (!opts.deferLinks) saveLinks();
  return {
    saveLinks,
    plan: {
      profile,
      updates: p.updates,
      unchanged: p.unchanged,
      newLocos: p.newLocos.map(({ suffix: _s, ...n }) => n),
    },
    newLocos: out,
  };
}
