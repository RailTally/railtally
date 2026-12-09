// DecoderPro roster import (roadmap 4.2, maintainer picks 2026-11-29):
//   - Each roster entry is matched (match.ts). Linked and matched locos get their DCC details
//     from JMRI every time (DecoderPro is where those are set): DCC address, decoder, function
//     labels, and DCC status when JMRI shows a decoder. Road name, number, maker and model are
//     never changed (RailTally owns them; road changes go through modifications).
//   - Locos with no match are created as owned items (ticked by default): JMRI's maker, model,
//     road name and number, the scale picked on the import page, and the DCC details. Unknown
//     makers and road names become new list entries, like the spreadsheet import.
//   - Ambiguous entries are skipped unless the person picks an item (or "new").
//   - Every touched loco gets a stored link (external_refs, jmri_roster) holding the JMRI fields
//     RailTally doesn't model, so a later export loses nothing. CVs are never involved.
//   - The batch keeps what each updated item and link had before, so Undo puts it back and
//     trashes what the import created.

import type { Db } from '@railtally/db';
import { externalRefs, importBatches, importBatchRows, items, products, roadNames } from '@railtally/db/schema';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { type ApplyRequest, replayedImport } from '../import/request.ts';
import { currentSection, linksToRemove, linksTouchedLater, snapshot, stillAsImported } from '../import/undo-guard.ts';
import { createItem, getItem, updateItem } from '../items/service.ts';
import { messageMap, msg, messageText as T } from '../messages.ts';
import { normalizeName } from '../normalize.ts';
import { createProduct } from '../products/service.ts';
import type { ReferenceKind } from '../reference/registry.ts';
import { createReference, getReference, resolveReference } from '../reference/service.ts';
import { reindexItems } from '../search.ts';
import { type JmriDecoderInput, resolveJmriDecoder } from './decoders.ts';
import { type JmriMatch, type JmriMatchInput, matchJmriRoster } from './match.ts';

/** A roster entry as `readJmriRoster` (packages/importers) returns it. */
export interface JmriRosterImportEntry extends JmriMatchInput, JmriDecoderInput {
  fileName: string | null;
  mfg: string | null;
  model: string | null;
  owner: string | null;
  comment: string | null;
  longAddress: boolean | null;
  functionLabels: Record<string, string>;
  rosterGroups: string[];
  attributes: Record<string, string>;
  dateUpdated: string | null;
  extra: Record<string, unknown>;
}

/** What to do with one entry: the default for its match unless the person chose otherwise. */
export type JmriRosterChoice = 'skip' | 'new' | { itemId: string };

export interface JmriRosterOptions {
  /** Which JMRI layout this roster is from; empty for the usual single one. */
  profile?: string;
  /** Scale for new locos (required when any are created). */
  scaleId?: string | null;
  choices?: Record<string, JmriRosterChoice>;
}

export interface JmriChange {
  field: 'address' | 'decoder' | 'dccStatus' | 'functionLabels';
  label: string;
  before: string | null;
  after: string;
}

export interface JmriRosterRow {
  entryId: string;
  /** "Norfolk Southern 3052 · EMD GP40-2 (Atlas)" */
  label: string;
  match: JmriMatch;
  /** What will happen with the current choices. */
  action: 'update' | 'create' | 'skip';
  /** The item it updates (linked, matched or picked). */
  item: { id: string; label: string } | null;
  candidates: { id: string; label: string }[];
  changes: JmriChange[];
  /** For a new loco: what it will be made from (names that aren't in your lists yet are marked new). */
  creates: {
    manufacturer: { name: string; isNew: boolean } | null;
    roadName: { name: string; isNew: boolean } | null;
    product: string;
    decoder: string | null;
  } | null;
  warnings: string[];
}

export interface JmriRosterPlan {
  profile: string;
  rows: JmriRosterRow[];
  counts: { entries: number; update: number; create: number; skip: number; ambiguous: number; changes: number };
  /** True when new locos are chosen, so a scale is needed. */
  needsScale: boolean;
}

interface LocoPatch {
  shortAddress?: number | null;
  longAddress?: number | null;
  decoderModelId?: string | null;
  dccStatus?: string | null;
  functionLabels?: Record<string, string>;
}

interface Work extends JmriRosterRow {
  entry: JmriRosterImportEntry;
  patch: LocoPatch;
  before: LocoPatch;
  decoderModelId: string | null;
  decoderSound: boolean | null;
}

const LABEL_MAX = 40;

const DCC_LABEL = messageMap('jmri.dcc', ['dc_only', 'dcc_ready', 'dcc_installed', 'dcc_sound']) as Record<
  string,
  string
>;

function entryLabel(e: JmriRosterImportEntry): string {
  const lettering = [e.roadName, e.roadNumber].filter(Boolean).join(' ') || e.id;
  const model = [e.model, e.mfg ? `(${e.mfg})` : null].filter(Boolean).join(' ');
  return model ? `${lettering} · ${model}` : lettering;
}

/** Readable labels for items: name or product, road mark/name and number. */
function itemLabels(db: Db, collectionId: string, ids: string[]): Map<string, string> {
  if (!ids.length) return new Map();
  const rows = db
    .select({
      id: items.id,
      name: items.name,
      productName: products.name,
      number: items.currentRoadNumber,
      mark: items.currentReportingMark,
      road: roadNames.name,
      status: items.status,
    })
    .from(items)
    .leftJoin(products, eq(products.id, items.productId))
    .leftJoin(roadNames, eq(roadNames.id, items.currentRoadNameId))
    .where(and(eq(items.collectionId, collectionId), inArray(items.id, ids)))
    .all();
  return new Map(
    rows.map((r) => {
      const lettering = [r.mark ?? r.road, r.number].filter(Boolean).join(' ');
      const name = r.name ?? r.productName ?? T('common.unnamedItem');
      return [r.id, `${lettering ? `${lettering} · ` : ''}${name}${r.status === 'preordered' ? ' (preordered)' : ''}`];
    }),
  );
}

const labelsText = (l: Record<string, string> | null | undefined) =>
  l && Object.keys(l).length
    ? Object.entries(l)
        .sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)))
        .map(([k, v]) => `${k} ${v}`)
        .join(', ')
    : null;

const sameLabels = (a: Record<string, string>, b: Record<string, string>) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

/** Function labels as RailTally can store them (F0–F99, up to 40 characters). */
function cleanLabels(labels: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(labels)) {
    if (/^F\d{1,2}$/.test(k) && v.trim()) out[k] = v.trim().slice(0, LABEL_MAX);
  }
  return out;
}

/** The DCC fields JMRI says this loco should have, and the warnings for what can't be used. */
function dccFromJmri(
  e: JmriRosterImportEntry,
  decoderModelId: string | null,
  decoderSound: boolean | null,
  current: { dccStatus: string | null } | null,
): { patch: LocoPatch; warnings: string[] } {
  const patch: LocoPatch = {};
  const warnings: string[] = [];
  if (e.dccAddress !== null) {
    const long = e.longAddress ?? e.dccAddress > 127;
    if (long && e.dccAddress <= 10_239) patch.longAddress = e.dccAddress;
    else if (!long && e.dccAddress <= 127) patch.shortAddress = e.dccAddress;
    else warnings.push(T('jmri.addressOutOfRange', { address: e.dccAddress }));
  }
  if (decoderModelId) patch.decoderModelId = decoderModelId;
  else if (e.decoderFamily || e.decoderModel) {
    warnings.push(T('jmri.decoderMissing', { decoder: [e.decoderFamily, e.decoderModel].filter(Boolean).join(' / ') }));
  }
  if (e.decoderFamily || e.decoderModel) {
    const now = current?.dccStatus ?? null;
    if (decoderSound === true) patch.dccStatus = 'dcc_sound';
    else if (now !== 'dcc_sound' && now !== 'dcc_installed') patch.dccStatus = 'dcc_installed';
  }
  const labels = cleanLabels(e.functionLabels);
  if (Object.keys(labels).length) patch.functionLabels = labels;
  return { patch, warnings };
}

function plan(db: Db, collectionId: string, entries: readonly JmriRosterImportEntry[], opts: JmriRosterOptions) {
  const profile = (opts.profile ?? '').trim();
  const choices = opts.choices ?? {};
  const matches = matchJmriRoster(db, collectionId, profile, entries);
  const idsToLabel = new Set<string>();
  for (const m of matches) {
    if (m.match.kind === 'linked' || m.match.kind === 'matched') idsToLabel.add(m.match.itemId);
    if (m.match.kind === 'ambiguous') for (const c of m.match.candidates) idsToLabel.add(c);
  }
  const labels = itemLabels(db, collectionId, [...idsToLabel]);
  const claimedByChoice = new Map<string, string>();

  const work: Work[] = entries.map((entry, i) => {
    const m = matches[i] as (typeof matches)[number];
    const choice = choices[entry.id];
    const candidates = m.match.kind === 'ambiguous' ? m.match.candidates : [];
    let targetId: string | null = null;
    let action: Work['action'];
    if (choice === 'skip') action = 'skip';
    else if (choice === 'new' && m.match.kind === 'linked') {
      // Linked already (by an earlier import, perhaps this very one sent again): adding it as
      // new would make a second item and move the link (Codex adversarial review, batch 5).
      throw new CoreError('validation_failed', msg('jmri.alreadyLinked', { entry: entry.id }));
    } else if (choice === 'new') action = 'create';
    else if (choice && typeof choice === 'object') {
      const allowed =
        candidates.includes(choice.itemId) ||
        ((m.match.kind === 'linked' || m.match.kind === 'matched') && m.match.itemId === choice.itemId);
      if (!allowed) throw new CoreError('validation_failed', msg('jmri.notAChoice', { entry: entry.id }));
      targetId = choice.itemId;
      action = 'update';
    } else if (m.match.kind === 'linked' || m.match.kind === 'matched') {
      targetId = m.match.itemId;
      action = 'update';
    } else action = m.match.kind === 'new' ? 'create' : 'skip';

    if (targetId) {
      const other = claimedByChoice.get(targetId);
      if (other) throw new CoreError('validation_failed', msg('jmri.bothUpdate', { entry: entry.id, other }));
      claimedByChoice.set(targetId, entry.id);
    }

    const decoder = resolveJmriDecoder(db, collectionId, entry);
    const decoderSound = decoder.decoderModelId
      ? ((
          getReference(db, collectionId, 'decoder_model', decoder.decoderModelId) as {
            attributes?: { sound?: boolean };
          }
        ).attributes?.sound ?? null)
      : null;
    const current = targetId ? getItem(db, collectionId, targetId).locomotive : null;
    const dcc = dccFromJmri(entry, decoder.decoderModelId, decoderSound, current);
    const changes: JmriChange[] = [];
    const before: LocoPatch = {};
    const patch: LocoPatch = {};
    if (action === 'update' && targetId) {
      const cur = current ?? {
        shortAddress: null,
        longAddress: null,
        decoderModelId: null,
        dccStatus: null,
        functionLabels: {},
      };
      for (const key of ['shortAddress', 'longAddress'] as const) {
        const next = dcc.patch[key];
        if (next !== undefined && next !== cur[key]) {
          patch[key] = next;
          before[key] = cur[key];
          changes.push({
            field: 'address',
            label: key === 'longAddress' ? T('jmri.label.longAddress') : T('jmri.label.shortAddress'),
            before: cur[key] === null ? null : String(cur[key]),
            after: String(next),
          });
        }
      }
      if (dcc.patch.decoderModelId && dcc.patch.decoderModelId !== cur.decoderModelId) {
        patch.decoderModelId = dcc.patch.decoderModelId;
        before.decoderModelId = cur.decoderModelId;
        const name = (id: string | null) => (id ? getReference(db, collectionId, 'decoder_model', id).name : null);
        changes.push({
          field: 'decoder',
          label: T('jmri.label.decoder'),
          before: name(cur.decoderModelId),
          after: name(dcc.patch.decoderModelId) ?? '',
        });
      }
      if (dcc.patch.dccStatus && dcc.patch.dccStatus !== cur.dccStatus) {
        patch.dccStatus = dcc.patch.dccStatus;
        before.dccStatus = cur.dccStatus;
        changes.push({
          field: 'dccStatus',
          label: T('jmri.label.dcc'),
          before: cur.dccStatus ? (DCC_LABEL[cur.dccStatus] ?? cur.dccStatus) : null,
          after: DCC_LABEL[dcc.patch.dccStatus] ?? dcc.patch.dccStatus,
        });
      }
      if (dcc.patch.functionLabels && !sameLabels(dcc.patch.functionLabels, cur.functionLabels ?? {})) {
        patch.functionLabels = dcc.patch.functionLabels;
        before.functionLabels = cur.functionLabels ?? {};
        changes.push({
          field: 'functionLabels',
          label: T('jmri.label.functionLabels'),
          before: labelsText(cur.functionLabels),
          after: labelsText(dcc.patch.functionLabels) ?? '',
        });
      }
    }

    let creates: Work['creates'] = null;
    if (action === 'create') {
      const maker = entry.mfg ? resolveReference(db, collectionId, 'manufacturer', entry.mfg) : null;
      creates = {
        manufacturer: entry.mfg ? { name: maker?.name ?? entry.mfg, isNew: !maker } : null,
        roadName: entry.roadName
          ? {
              name: m.roadNameId ? getReference(db, collectionId, 'road_name', m.roadNameId).name : entry.roadName,
              isNew: !m.roadNameId,
            }
          : null,
        product: entry.model ?? entry.id,
        decoder: decoder.decoderModelId
          ? getReference(db, collectionId, 'decoder_model', decoder.decoderModelId).name
          : null,
      };
      Object.assign(patch, dcc.patch);
    }

    return {
      entryId: entry.id,
      label: entryLabel(entry),
      match: m.match,
      action,
      item: targetId ? { id: targetId, label: labels.get(targetId) ?? T('jmri.label.item') } : null,
      candidates: candidates.map((id) => ({ id, label: labels.get(id) ?? T('jmri.label.item') })),
      changes,
      creates,
      warnings: action === 'skip' ? [] : dcc.warnings,
      entry,
      patch,
      before,
      decoderModelId: decoder.decoderModelId,
      decoderSound,
    };
  });
  return { profile, work };
}

const publicRow = ({ entry: _e, patch: _p, before: _b, decoderModelId: _d, decoderSound: _s, ...row }: Work) =>
  row as JmriRosterRow;

export function planJmriRosterImport(
  db: Db,
  collectionId: string,
  entries: readonly JmriRosterImportEntry[],
  opts: JmriRosterOptions = {},
): JmriRosterPlan {
  const { profile, work } = plan(db, collectionId, entries, opts);
  const rows = work.map(publicRow);
  return {
    profile,
    rows,
    counts: {
      entries: rows.length,
      update: rows.filter((r) => r.action === 'update').length,
      create: rows.filter((r) => r.action === 'create').length,
      skip: rows.filter((r) => r.action === 'skip').length,
      ambiguous: rows.filter((r) => r.match.kind === 'ambiguous').length,
      changes: rows.reduce((a, r) => a + r.changes.length, 0),
    },
    needsScale: rows.some((r) => r.action === 'create'),
  };
}

/** What the link keeps from JMRI: everything RailTally doesn't model. Never CVs. */
function linkExtra(e: JmriRosterImportEntry): Record<string, unknown> {
  return {
    fileName: e.fileName,
    owner: e.owner,
    comment: e.comment,
    decoderFamily: e.decoderFamily,
    decoderModel: e.decoderModel,
    decoderManufacturerId: e.decoderManufacturerId,
    rosterGroups: e.rosterGroups,
    attributes: e.attributes,
    dateUpdated: e.dateUpdated,
    jmri: e.extra,
  };
}

const NEW_DEFAULTS: Partial<Record<ReferenceKind, Record<string, unknown>>> = { road_name: { kind: 'regional' } };

interface LinkBefore {
  refId: string;
  extra: Record<string, unknown>;
  lastSyncedAt: number | null;
  /** The item it pointed at (a link can move to another item when the person picks one). */
  targetId?: string;
}

export function applyJmriRosterImport(
  db: Db,
  ctx: Context,
  entries: readonly JmriRosterImportEntry[],
  opts: JmriRosterOptions & {
    sourceFilename?: string | null;
    sourceAttachmentId?: string | null;
    /** One per preview: the same import sent again returns the first (Codex adversarial review, batch 5). */
    request?: ApplyRequest;
  } = {},
): { batch: typeof importBatches.$inferSelect; plan: JmriRosterPlan } {
  const again = replayedImport(db, ctx.collectionId, opts.request);
  if (again) {
    // Answered from the first import: its counts come from its record (what it did), the rows
    // are worked out again without the choices it already used (its new locos are linked now)
    // (Codex adversarial reviews 2026-12-09, batch 5).
    const now = planJmriRosterImport(db, ctx.collectionId, entries, { ...opts, choices: {} });
    const done = (again.summary ?? {}) as Record<string, unknown>;
    const counts = { ...now.counts };
    for (const k of Object.keys(counts) as (keyof typeof counts)[]) {
      if (typeof done[k] === 'number') counts[k] = done[k] as number;
    }
    return { batch: again, plan: { ...now, counts } };
  }
  const result = planJmriRosterImport(db, ctx.collectionId, entries, opts);
  const { profile, work } = plan(db, ctx.collectionId, entries, opts);
  const live = work.filter((w) => w.action !== 'skip');
  if (!live.length) throw new CoreError('validation_failed', msg('jmri.nothingImportEveryLoco'));
  const creating = live.filter((w) => w.action === 'create');
  if (creating.length && !opts.scaleId) {
    throw new CoreError('validation_failed', msg('jmri.pickScaleNewLocos'));
  }
  if (opts.scaleId) getReference(db, ctx.collectionId, 'scale', opts.scaleId); // must exist

  const now = Date.now();
  const touched: string[] = [];
  const batchId = db.transaction((tx) => {
    const t = tx as unknown as Db;
    const batch = t
      .insert(importBatches)
      .values({
        collectionId: ctx.collectionId,
        sourceKind: 'jmri_roster',
        requestId: opts.request?.id ?? null,
        sourceFilename: opts.sourceFilename ?? null,
        sourceAttachmentId: opts.sourceAttachmentId ?? null,
        status: 'applied',
        appliedAt: now,
        createdBy: ctx.actor.userId ?? null,
        summary: {},
      })
      .returning()
      .get();
    const record = (targetType: string, targetId: string, action: 'created' | 'updated') =>
      t
        .insert(importBatchRows)
        .values({ batchId: batch.id, targetType, targetId, action, sourceSheet: 'roster', sourceRow: null })
        .run();

    const refCache = new Map<string, string>();
    const pick = (kind: ReferenceKind, name: string | null, existing: string | null): string | null => {
      if (existing) return existing;
      if (!name) return null;
      const found = resolveReference(t, ctx.collectionId, kind, name);
      if (found) return found.id;
      const key = `${kind}:${normalizeName(name)}`;
      const cached = refCache.get(key);
      if (cached) return cached;
      const ref = createReference(t, ctx, kind, { name, ...NEW_DEFAULTS[kind] });
      refCache.set(key, ref.id);
      record(kind, ref.id, 'created');
      return ref.id;
    };
    const productCache = new Map<string, string>();
    const productFor = (manufacturerId: string | null, name: string, prototypeModelId: string | null) => {
      const key = `${manufacturerId ?? ''}|${normalizeName(name)}`;
      const cached = productCache.get(key);
      if (cached) return cached;
      const existing = t
        .select({ id: products.id, name: products.name })
        .from(products)
        .where(
          and(
            eq(products.collectionId, ctx.collectionId),
            eq(products.category, 'locomotive'),
            eq(products.scaleId, opts.scaleId as string),
            isNull(products.deletedAt),
            ...(manufacturerId ? [eq(products.manufacturerId, manufacturerId)] : [isNull(products.manufacturerId)]),
          ),
        )
        .all()
        .find((p) => normalizeName(p.name) === normalizeName(name));
      const id =
        existing?.id ??
        (() => {
          const created = createProduct(t, ctx, {
            category: 'locomotive',
            name,
            manufacturerId,
            scaleId: opts.scaleId,
            prototypeModelId,
          }).product.id;
          record('product', created, 'created');
          return created;
        })();
      productCache.set(key, id);
      return id;
    };

    const updates: { itemId: string; before: LocoPatch; after: Record<string, unknown> }[] = [];
    const linksBefore: LinkBefore[] = [];
    const linksCreated: string[] = [];
    // Links moved off an item to this entry (renamed in JMRI), kept whole for Undo.
    const linksRemoved: (typeof externalRefs.$inferSelect)[] = [];

    for (const w of live) {
      const e = w.entry;
      let itemId: string;
      if (w.action === 'create') {
        const manufacturerId = pick('manufacturer', e.mfg, null);
        const roadNameId = pick('road_name', e.roadName, null);
        const prototype = e.model ? resolveReference(t, ctx.collectionId, 'prototype_model', e.model) : null;
        const productId = productFor(manufacturerId, e.model ?? e.id, prototype?.id ?? null);
        const item = createItem(t, ctx, {
          productId,
          status: 'owned',
          deliveredRoadNameId: roadNameId,
          deliveredRoadNumber: e.roadNumber,
          currentRoadNameId: roadNameId,
          currentRoadNumber: e.roadNumber,
          acquisitionType: 'unknown',
          costStatus: 'unknown',
          ...(e.comment ? { notes: e.comment } : {}),
          ...(Object.keys(w.patch).length ? { locomotive: w.patch } : {}),
        });
        itemId = item.id;
        record('item', itemId, 'created');
      } else {
        itemId = w.item?.id as string;
        if (Object.keys(w.patch).length) {
          const item = getItem(t, ctx.collectionId, itemId);
          updateItem(t, ctx, itemId, { version: item.version, locomotive: w.patch });
          // What the import wrote, so Undo can tell what was changed since (L2 review C4).
          const now = currentSection(getItem(t, ctx.collectionId, itemId), 'locomotive');
          updates.push({ itemId, before: w.before, after: snapshot(now, Object.keys(w.before)) });
          record('item', itemId, 'updated');
        }
      }
      touched.push(itemId);

      // An item has one link per roster: an old one (entry renamed in JMRI) moves to this entry.
      const stale = t
        .select()
        .from(externalRefs)
        .where(
          and(
            eq(externalRefs.collectionId, ctx.collectionId),
            eq(externalRefs.system, 'jmri_roster'),
            eq(externalRefs.profile, profile),
            eq(externalRefs.targetType, 'item'),
            eq(externalRefs.targetId, itemId),
          ),
        )
        .all()
        .filter((r) => r.externalId !== e.id);
      for (const old of stale) {
        linksRemoved.push(old);
        t.delete(externalRefs).where(eq(externalRefs.id, old.id)).run();
        writeAudit(t, {
          collectionId: ctx.collectionId,
          actor: ctx.actor,
          action: 'delete',
          targetType: 'external_ref',
          targetId: old.id,
          changes: { externalId: [old.externalId, null] },
        });
      }

      // The stored link: made, or refreshed with what JMRI says now.
      const existing = t
        .select()
        .from(externalRefs)
        .where(
          and(
            eq(externalRefs.collectionId, ctx.collectionId),
            eq(externalRefs.system, 'jmri_roster'),
            eq(externalRefs.profile, profile),
            eq(externalRefs.externalId, e.id),
          ),
        )
        .get();
      const extra = linkExtra(e) as Record<string, never>;
      if (existing) {
        linksBefore.push({
          refId: existing.id,
          extra: existing.extra,
          lastSyncedAt: existing.lastSyncedAt,
          targetId: existing.targetId,
        });
        t.update(externalRefs)
          .set({ targetType: 'item', targetId: itemId, extra, lastSyncedAt: now, updatedAt: now })
          .where(eq(externalRefs.id, existing.id))
          .run();
        writeAudit(t, {
          collectionId: ctx.collectionId,
          actor: ctx.actor,
          action: 'update',
          targetType: 'external_ref',
          targetId: existing.id,
          changes: { itemId: [existing.targetId, itemId] },
        });
      } else {
        const ref = t
          .insert(externalRefs)
          .values({
            collectionId: ctx.collectionId,
            system: 'jmri_roster',
            profile,
            targetType: 'item',
            targetId: itemId,
            externalId: e.id,
            extra,
            lastSyncedAt: now,
          })
          .returning()
          .get();
        linksCreated.push(ref.id);
        writeAudit(t, {
          collectionId: ctx.collectionId,
          actor: ctx.actor,
          action: 'create',
          targetType: 'external_ref',
          targetId: ref.id,
          changes: { system: [null, 'jmri_roster'], externalId: [null, e.id] },
        });
      }
    }

    t.update(importBatches)
      .set({
        summary: {
          mode: 'jmri_roster',
          profile,
          ...(opts.request ? { requestFingerprint: opts.request.fingerprint } : {}),
          ...result.counts,
          // For Undo: what updated items and existing links had before, and the links made.
          before: updates,
          linksBefore,
          linksCreated,
          linksRemoved,
        } as unknown as Record<string, never>,
      })
      .where(eq(importBatches.id, batch.id))
      .run();
    return batch.id;
  });
  reindexItems(db, touched);
  const batch = db
    .select()
    .from(importBatches)
    .where(eq(importBatches.id, batchId))
    .get() as typeof importBatches.$inferSelect;
  return { batch, plan: result };
}

/**
 * Undo's JMRI part, run inside undoImport's transaction before it trashes what the import
 * created: puts back each updated item's DCC details and each link as it was, and removes the
 * links the import made.
 */
export function restoreJmriRosterImport(
  db: Db,
  ctx: Context,
  batch: typeof importBatches.$inferSelect,
  /** Items Undo keeps: their links stay. */
  keep: ReadonlySet<string> = new Set(),
): number {
  const s = batch.summary as {
    before?: { itemId: string; before: LocoPatch; after?: Record<string, unknown> }[];
    linksBefore?: LinkBefore[];
    linksCreated?: string[];
    linksRemoved?: (typeof externalRefs.$inferSelect)[];
  };
  let restored = 0;
  for (const b of (s.before ?? []).slice().reverse()) {
    try {
      const item = getItem(db, ctx.collectionId, b.itemId);
      if (item.deletedAt !== null) continue;
      // Only fields still as the import left them (L2 review C4).
      const { patch } = stillAsImported(b.before, b.after, currentSection(item, 'locomotive'));
      if (Object.keys(patch).length === 0) continue;
      updateItem(db, ctx, b.itemId, { version: item.version, locomotive: patch });
      restored++;
    } catch (e) {
      if (!(e instanceof CoreError && e.code === 'not_found')) throw e;
    }
  }
  const later = linksTouchedLater(db, batch);
  for (const l of s.linksBefore ?? []) {
    if (later.has(l.refId)) continue; // a later import changed it since
    db.update(externalRefs)
      .set({
        extra: l.extra as Record<string, never>,
        lastSyncedAt: l.lastSyncedAt,
        ...(l.targetId ? { targetId: l.targetId } : {}),
        updatedAt: Date.now(),
      })
      .where(and(eq(externalRefs.id, l.refId), eq(externalRefs.collectionId, ctx.collectionId)))
      .run();
  }
  // Links made for items Undo keeps stay with them.
  const created = linksToRemove(db, ctx.collectionId, s.linksCreated ?? [], keep);
  if (created.length) {
    db.delete(externalRefs)
      .where(and(eq(externalRefs.collectionId, ctx.collectionId), inArray(externalRefs.id, created)))
      .run();
    for (const id of created) {
      writeAudit(db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'delete',
        targetType: 'external_ref',
        targetId: id,
      });
    }
  }
  for (const old of s.linksRemoved ?? []) {
    db.insert(externalRefs).values(old).onConflictDoNothing().run();
    writeAudit(db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'restore',
      targetType: 'external_ref',
      targetId: old.id,
    });
  }
  return restored;
}
