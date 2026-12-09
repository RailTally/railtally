// OperationsPro import (roadmap 4.3, maintainer picks 2026-11-30):
//   - Cars match your rolling stock and engines your locomotives, with the roster's rules
//     (match.ts): a stored link, then road + number; anything unclear is "needs your choice".
//   - Matched items only get what's empty in RailTally: car type (cars), locomotive model
//     (engines), length, weight (cars, ounces), built date and colour (cars). Nothing that's
//     already filled in changes, so JMRI's calculated weights never replace measured ones.
//   - Cars and engines with no match are listed but left out unless the person picks "add"
//     (an Ops roster often holds cars that aren't yours). New ones get the scale picked on the
//     import page (suggested from Operations.xml).
//   - Operating data (locations, kernels, consists, loads, moves) stays in JMRI; the link
//     (external_refs, jmri_ops_car / jmri_ops_engine) keeps it in `extra`.
//   - The batch keeps what each updated item had, so Undo puts it back and trashes what the
//     import created.

import type { Db } from '@railtally/db';
import { externalRefs, importBatches, importBatchRows, items, products, roadNames } from '@railtally/db/schema';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { type ApplyRequest, replayedImport } from '../import/request.ts';
import { currentSection, linksToRemove, linksTouchedLater, snapshot, stillAsImported } from '../import/undo-guard.ts';
import { createItem, getItem, updateItem } from '../items/service.ts';
import { msg, messageText as T } from '../messages.ts';
import { normalizeName } from '../normalize.ts';
import { createProduct } from '../products/service.ts';
import type { ReferenceKind } from '../reference/registry.ts';
import { createReference, getReference, resolveReference } from '../reference/service.ts';
import { reindexItems } from '../search.ts';
import { type JmriMatch, type JmriMatchScope, matchJmriEntries } from './match.ts';

export type JmriOpsKind = 'car' | 'engine';

/** A car or engine as `readJmriOps` (packages/importers) returns it. */
export interface JmriOpsImportEntry {
  kind: JmriOpsKind;
  id: string;
  roadName: string | null;
  roadNumber: string | null;
  type: string | null;
  length: number | null;
  weightOz: number | null;
  weightTons: number | null;
  built: string | null;
  color: string | null;
  owner: string | null;
  comment: string | null;
  model: string | null;
  group: string | null;
  extra: Record<string, string>;
}

export interface JmriOpsData {
  cars: readonly JmriOpsImportEntry[];
  engines: readonly JmriOpsImportEntry[];
  /** From Operations.xml; null when it wasn't uploaded (feet is JMRI's default). */
  lengthUnit?: 'feet' | 'meters' | null;
  /** JMRI's scale number from Operations.xml, used to suggest the scale for new items. */
  scale?: number | null;
}

/** What to do with one car or engine; keys are "car:<JMRI ID>" / "engine:<JMRI ID>". */
export type JmriOpsChoice = 'skip' | 'new' | { itemId: string };

export interface JmriOpsOptions {
  profile?: string;
  scaleId?: string | null;
  choices?: Record<string, JmriOpsChoice>;
}

export interface JmriOpsChange {
  field: 'carType' | 'model' | 'length' | 'weight' | 'built' | 'color';
  label: string;
  before: null;
  after: string;
}

export interface JmriOpsRow {
  key: string;
  kind: JmriOpsKind;
  entryId: string;
  /** "NS 76430 · HopCoal" */
  label: string;
  match: JmriMatch;
  action: 'update' | 'create' | 'skip';
  item: { id: string; label: string } | null;
  candidates: { id: string; label: string }[];
  /** Empty fields that will be filled in. */
  changes: JmriOpsChange[];
  /** For a new item: what it will be made from. */
  creates: {
    name: string;
    roadName: { name: string; isNew: boolean } | null;
    carType: { name: string; isNew: boolean } | null;
  } | null;
  warnings: string[];
}

export interface JmriOpsPlan {
  profile: string;
  rows: JmriOpsRow[];
  counts: {
    cars: number;
    engines: number;
    update: number;
    create: number;
    skip: number;
    ambiguous: number;
    changes: number;
    new: number;
  };
  needsScale: boolean;
  /** The scale Operations.xml names, if it's in your scales list. */
  suggestedScaleId: string | null;
}

/** Equipment fields the import may fill in. */
interface EquipmentPatch {
  carTypeId?: string | null;
  prototypeModelId?: string | null;
  lengthScaleFt?: number | null;
  weightG?: number | null;
  builtLabel?: string | null;
  color?: string | null;
}

interface Work extends JmriOpsRow {
  entry: JmriOpsImportEntry;
  patch: EquipmentPatch;
  /** A car type that doesn't exist yet, created at apply time. */
  newCarType: string | null;
}

const OZ_TO_G = 28.349523125;
const FT_PER_M = 1 / 0.3048;

/** JMRI's scale numbers (Operations → Settings) to the usual scale names. */
const JMRI_SCALES: Record<number, string> = {
  1: 'Z',
  2: 'N',
  3: 'TT',
  4: 'HOn3',
  5: 'OO',
  6: 'HO',
  7: 'Sn3',
  8: 'S',
  9: 'On3',
  10: 'O',
};

const SCOPES: Record<JmriOpsKind, JmriMatchScope> = {
  car: { system: 'jmri_ops_car', category: 'rolling_stock' },
  engine: { system: 'jmri_ops_engine', category: 'locomotive' },
};

const keyOf = (e: { kind: JmriOpsKind; id: string }) => `${e.kind}:${e.id}`;

function entryLabel(e: JmriOpsImportEntry): string {
  const lettering = [e.roadName, e.roadNumber].filter(Boolean).join(' ') || e.id;
  const what = e.kind === 'car' ? e.type : e.model;
  return what ? `${lettering} · ${what}` : lettering;
}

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

/** Length in scale feet from the file's unit; null when missing or out of range. */
function lengthFt(e: JmriOpsImportEntry, unit: JmriOpsData['lengthUnit']): number | null {
  if (e.length === null || e.length <= 0) return null;
  const ft = unit === 'meters' ? e.length * FT_PER_M : e.length;
  return ft > 0 && ft <= 200 ? Math.round(ft * 100) / 100 : null;
}

function weightG(e: JmriOpsImportEntry, unit: JmriOpsData['lengthUnit']): number | null {
  if (e.kind !== 'car' || e.weightOz === null || e.weightOz <= 0 || unit === 'meters') return null;
  const g = Math.round(e.weightOz * OZ_TO_G * 10) / 10;
  return g <= 100_000 ? g : null;
}

const fmtFt = (ft: number) => `${Math.round(ft * 10) / 10} ${T('jmriOps.unit.scaleFt')}`;
const fmtOz = (oz: number) => `${oz} oz`;

function plan(db: Db, collectionId: string, data: JmriOpsData, opts: JmriOpsOptions) {
  const profile = (opts.profile ?? '').trim();
  const choices = opts.choices ?? {};
  const unit = data.lengthUnit ?? 'feet';
  const all = [...data.cars, ...data.engines];
  const matches = new Map<string, ReturnType<typeof matchJmriEntries>[number]>();
  for (const kind of ['car', 'engine'] as const) {
    const list = kind === 'car' ? data.cars : data.engines;
    const results = matchJmriEntries(
      db,
      collectionId,
      SCOPES[kind],
      profile,
      list.map((e) => ({ id: e.id, roadName: e.roadName, roadNumber: e.roadNumber, dccAddress: null })),
    );
    list.forEach((e, i) => {
      matches.set(keyOf(e), results[i] as (typeof results)[number]);
    });
  }
  const ids = new Set<string>();
  for (const m of matches.values()) {
    if (m.match.kind === 'linked' || m.match.kind === 'matched') ids.add(m.match.itemId);
    if (m.match.kind === 'ambiguous') for (const c of m.match.candidates) ids.add(c);
  }
  const labels = itemLabels(db, collectionId, [...ids]);
  const claimed = new Map<string, string>();
  const carTypeCache = new Map<string, { id: string; name: string } | null>();
  const carTypeOf = (text: string) => {
    if (!carTypeCache.has(text)) {
      const r = resolveReference(db, collectionId, 'car_type', text);
      carTypeCache.set(text, r ? { id: r.id, name: r.name } : null);
    }
    return carTypeCache.get(text) ?? null;
  };

  const work: Work[] = all.map((entry) => {
    const key = keyOf(entry);
    const m = matches.get(key) as NonNullable<ReturnType<typeof matches.get>>;
    const choice = choices[key];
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
    } else action = 'skip'; // new and ambiguous: only when the person picks

    if (targetId) {
      const other = claimed.get(targetId);
      if (other) throw new CoreError('validation_failed', msg('jmri.bothUpdate', { entry: entry.id, other }));
      claimed.set(targetId, entry.id);
    }

    const warnings: string[] = [];
    const patch: EquipmentPatch = {};
    const changes: JmriOpsChange[] = [];
    let newCarType: string | null = null;
    const ft = lengthFt(entry, unit);
    const g = weightG(entry, unit);
    if (entry.kind === 'car' && entry.weightOz !== null && unit === 'meters') {
      warnings.push(T('jmriOps.weightMetric'));
    }
    const carType = entry.kind === 'car' && entry.type ? carTypeOf(entry.type) : null;
    const model =
      entry.kind === 'engine' && entry.model
        ? resolveReference(db, collectionId, 'prototype_model', entry.model)
        : null;
    if (entry.kind === 'engine' && entry.model && !model && action !== 'skip') {
      warnings.push(T('jmriOps.modelMissing', { model: entry.model }));
    }

    if (action === 'update' && targetId) {
      const item = getItem(db, collectionId, targetId);
      const eq0 = item.equipment;
      const empty = <K extends keyof NonNullable<typeof eq0>>(k: K) => !eq0 || eq0[k] === null || eq0[k] === undefined;
      if (entry.kind === 'car' && entry.type && empty('carTypeId')) {
        if (carType) {
          patch.carTypeId = carType.id;
          changes.push({ field: 'carType', label: T('jmriOps.label.carType'), before: null, after: carType.name });
        } else {
          newCarType = entry.type;
          changes.push({
            field: 'carType',
            label: T('jmriOps.label.carType'),
            before: null,
            after: T('jmriOps.newCarType', { name: entry.type }),
          });
        }
      }
      if (entry.kind === 'engine' && model && empty('prototypeModelId')) {
        const productModel = item.productId
          ? (db.select({ m: products.prototypeModelId }).from(products).where(eq(products.id, item.productId)).get()
              ?.m ?? null)
          : null;
        if (!productModel) {
          patch.prototypeModelId = model.id;
          changes.push({ field: 'model', label: T('jmriOps.label.model'), before: null, after: model.name });
        }
      }
      if (ft !== null && empty('lengthScaleFt')) {
        patch.lengthScaleFt = ft;
        changes.push({ field: 'length', label: T('jmriOps.label.length'), before: null, after: fmtFt(ft) });
      }
      if (g !== null && empty('weightG')) {
        patch.weightG = g;
        changes.push({
          field: 'weight',
          label: T('jmriOps.label.weight'),
          before: null,
          after: fmtOz(entry.weightOz as number),
        });
      }
      if (entry.built && empty('builtLabel')) {
        patch.builtLabel = entry.built.slice(0, 40);
        changes.push({ field: 'built', label: T('jmriOps.label.built'), before: null, after: patch.builtLabel });
      }
      if (entry.kind === 'car' && entry.color && empty('color')) {
        patch.color = entry.color.slice(0, 40);
        changes.push({ field: 'color', label: T('jmriOps.label.color'), before: null, after: patch.color });
      }
    }

    let creates: Work['creates'] = null;
    if (action === 'create') {
      if (entry.kind === 'car') {
        if (carType) patch.carTypeId = carType.id;
        else if (entry.type) newCarType = entry.type;
        if (entry.color) patch.color = entry.color.slice(0, 40);
        if (g !== null) patch.weightG = g;
      }
      if (ft !== null) patch.lengthScaleFt = ft;
      if (entry.built) patch.builtLabel = entry.built.slice(0, 40);
      creates = {
        name:
          entry.kind === 'car'
            ? (carType?.name ?? entry.type ?? T('jmriOps.car'))
            : (model?.name ?? entry.model ?? T('jmriOps.engine')),
        roadName: entry.roadName
          ? {
              name: m.roadNameId ? getReference(db, collectionId, 'road_name', m.roadNameId).name : entry.roadName,
              isNew: !m.roadNameId,
            }
          : null,
        carType: entry.kind === 'car' && entry.type ? { name: carType?.name ?? entry.type, isNew: !carType } : null,
      };
    }

    return {
      key,
      kind: entry.kind,
      entryId: entry.id,
      label: entryLabel(entry),
      match: m.match,
      action,
      item: targetId ? { id: targetId, label: labels.get(targetId) ?? T('jmri.label.item') } : null,
      candidates: candidates.map((id) => ({ id, label: labels.get(id) ?? T('jmri.label.item') })),
      changes,
      creates,
      warnings: action === 'skip' ? [] : warnings,
      entry,
      patch,
      newCarType,
    };
  });

  const scaleName = data.scale ? JMRI_SCALES[data.scale] : undefined;
  const suggestedScaleId = scaleName ? (resolveReference(db, collectionId, 'scale', scaleName)?.id ?? null) : null;
  return { profile, work, suggestedScaleId };
}

const publicRow = ({ entry: _e, patch: _p, newCarType: _n, ...row }: Work) => row as JmriOpsRow;

export function planJmriOpsImport(
  db: Db,
  collectionId: string,
  data: JmriOpsData,
  opts: JmriOpsOptions = {},
): JmriOpsPlan {
  const { profile, work, suggestedScaleId } = plan(db, collectionId, data, opts);
  const rows = work.map(publicRow);
  return {
    profile,
    rows,
    counts: {
      cars: data.cars.length,
      engines: data.engines.length,
      update: rows.filter((r) => r.action === 'update').length,
      create: rows.filter((r) => r.action === 'create').length,
      skip: rows.filter((r) => r.action === 'skip').length,
      ambiguous: rows.filter((r) => r.match.kind === 'ambiguous').length,
      changes: rows.reduce((a, r) => a + r.changes.length, 0),
      new: rows.filter((r) => r.match.kind === 'new').length,
    },
    needsScale: rows.some((r) => r.action === 'create'),
    suggestedScaleId,
  };
}

/** What the link keeps from JMRI: the operating data RailTally doesn't model. */
function linkExtra(e: JmriOpsImportEntry): Record<string, unknown> {
  return {
    roadName: e.roadName,
    roadNumber: e.roadNumber,
    type: e.type,
    model: e.model,
    owner: e.owner,
    comment: e.comment,
    group: e.group,
    weightTons: e.weightTons,
    jmri: e.extra,
  };
}

/** New road names from Ops text: JMRI uses reporting marks, so a mark-like name is one. */
function newRoadInput(name: string): Record<string, unknown> {
  const mark = name.trim().toUpperCase();
  const isMark = /^[A-Z][A-Z&]{0,5}$/.test(mark);
  return {
    name,
    kind: isMark && mark.length >= 3 && mark.endsWith('X') ? 'private_owner' : 'regional',
    ...(isMark ? { reportingMark: mark } : {}),
  };
}

interface LinkBefore {
  refId: string;
  extra: Record<string, unknown>;
  lastSyncedAt: number | null;
  targetId?: string;
}

export function applyJmriOpsImport(
  db: Db,
  ctx: Context,
  data: JmriOpsData,
  opts: JmriOpsOptions & {
    sourceFilename?: string | null;
    sourceAttachmentId?: string | null;
    /** One per preview: the same import sent again returns the first (Codex adversarial review, batch 5). */
    request?: ApplyRequest;
  } = {},
): { batch: typeof importBatches.$inferSelect; plan: JmriOpsPlan } {
  const again = replayedImport(db, ctx.collectionId, opts.request);
  if (again) {
    // Answered from the first import: its counts come from its record (what it did), the rows
    // are worked out again without the choices it already used (its new items are linked now)
    // (Codex adversarial reviews 2026-12-09, batch 5).
    const now = planJmriOpsImport(db, ctx.collectionId, data, { ...opts, choices: {} });
    const done = (again.summary ?? {}) as Record<string, unknown>;
    const counts = { ...now.counts };
    for (const k of Object.keys(counts) as (keyof typeof counts)[]) {
      if (typeof done[k] === 'number') counts[k] = done[k] as number;
    }
    return { batch: again, plan: { ...now, counts } };
  }
  const result = planJmriOpsImport(db, ctx.collectionId, data, opts);
  const { profile, work } = plan(db, ctx.collectionId, data, opts);
  const live = work.filter((w) => w.action !== 'skip');
  if (!live.length) throw new CoreError('validation_failed', msg('jmriOps.nothingToImport'));
  if (live.some((w) => w.action === 'create') && !opts.scaleId) {
    throw new CoreError('validation_failed', msg('jmriOps.pickScale'));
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
        sourceKind: 'jmri_ops',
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
    const record = (targetType: string, targetId: string, action: 'created' | 'updated', sheet: string) =>
      t
        .insert(importBatchRows)
        .values({ batchId: batch.id, targetType, targetId, action, sourceSheet: sheet, sourceRow: null })
        .run();

    const refCache = new Map<string, string>();
    const pick = (kind: ReferenceKind, name: string, input: Record<string, unknown>): string => {
      const found = resolveReference(t, ctx.collectionId, kind, name);
      if (found) return found.id;
      const key = `${kind}:${normalizeName(name)}`;
      const cached = refCache.get(key);
      if (cached) return cached;
      const ref = createReference(t, ctx, kind, input);
      refCache.set(key, ref.id);
      record(kind, ref.id, 'created', 'operations');
      return ref.id;
    };
    const productCache = new Map<string, string>();
    const productFor = (category: 'rolling_stock' | 'locomotive', name: string, prototypeModelId: string | null) => {
      const key = `${category}|${normalizeName(name)}`;
      const cached = productCache.get(key);
      if (cached) return cached;
      const existing = t
        .select({ id: products.id, name: products.name })
        .from(products)
        .where(
          and(
            eq(products.collectionId, ctx.collectionId),
            eq(products.category, category),
            eq(products.scaleId, opts.scaleId as string),
            isNull(products.manufacturerId),
            isNull(products.deletedAt),
          ),
        )
        .all()
        .find((p) => normalizeName(p.name) === normalizeName(name));
      const id =
        existing?.id ??
        (() => {
          const created = createProduct(t, ctx, {
            category,
            name,
            scaleId: opts.scaleId,
            ...(prototypeModelId ? { prototypeModelId } : {}),
          }).product.id;
          record('product', created, 'created', 'operations');
          return created;
        })();
      productCache.set(key, id);
      return id;
    };

    const updates: { itemId: string; before: EquipmentPatch; after: Record<string, unknown> }[] = [];
    const linksBefore: LinkBefore[] = [];
    const linksCreated: string[] = [];
    const linksRemoved: (typeof externalRefs.$inferSelect)[] = [];

    for (const w of live) {
      const e = w.entry;
      const sheet = e.kind === 'car' ? 'cars' : 'engines';
      const patch: EquipmentPatch = { ...w.patch };
      if (w.newCarType)
        patch.carTypeId = pick('car_type', w.newCarType, {
          name: w.newCarType,
          attributes: { jmri_type: w.newCarType.slice(0, 60) },
        });
      let itemId: string;
      if (w.action === 'create') {
        const roadNameId = e.roadName ? pick('road_name', e.roadName, newRoadInput(e.roadName)) : null;
        const model =
          e.kind === 'engine' && e.model ? resolveReference(t, ctx.collectionId, 'prototype_model', e.model) : null;
        const productId = productFor(
          e.kind === 'car' ? 'rolling_stock' : 'locomotive',
          w.creates?.name ?? e.id,
          model?.id ?? null,
        );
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
          ...(Object.keys(patch).length ? { equipment: patch } : {}),
        });
        itemId = item.id;
        record('item', itemId, 'created', sheet);
      } else {
        itemId = w.item?.id as string;
        if (Object.keys(patch).length) {
          const item = getItem(t, ctx.collectionId, itemId);
          const before: EquipmentPatch = {};
          for (const k of Object.keys(patch) as (keyof EquipmentPatch)[]) {
            (before as Record<string, unknown>)[k] = item.equipment?.[k] ?? null;
          }
          updateItem(t, ctx, itemId, { version: item.version, equipment: patch });
          // What the import wrote, so Undo can tell what was changed since (L2 review C4).
          const now = currentSection(getItem(t, ctx.collectionId, itemId), 'equipment');
          updates.push({ itemId, before, after: snapshot(now, Object.keys(before)) });
          record('item', itemId, 'updated', sheet);
        }
      }
      touched.push(itemId);

      const system = SCOPES[e.kind].system;
      // One link per item per Ops list: an old one (renumbered in JMRI) moves to this car.
      const stale = t
        .select()
        .from(externalRefs)
        .where(
          and(
            eq(externalRefs.collectionId, ctx.collectionId),
            eq(externalRefs.system, system),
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
      const existing = t
        .select()
        .from(externalRefs)
        .where(
          and(
            eq(externalRefs.collectionId, ctx.collectionId),
            eq(externalRefs.system, system),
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
            system,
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
          changes: { system: [null, system], externalId: [null, e.id] },
        });
      }
    }

    t.update(importBatches)
      .set({
        summary: {
          mode: 'jmri_ops',
          profile,
          ...(opts.request ? { requestFingerprint: opts.request.fingerprint } : {}),
          ...result.counts,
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
 * Undo's Ops part, run inside undoImport's transaction before it trashes what the import
 * created: empties the fields it filled in and puts each link back as it was.
 */
export function restoreJmriOpsImport(
  db: Db,
  ctx: Context,
  batch: typeof importBatches.$inferSelect,
  /** Items Undo keeps: their links stay. */
  keep: ReadonlySet<string> = new Set(),
): number {
  const s = batch.summary as {
    before?: { itemId: string; before: EquipmentPatch; after?: Record<string, unknown> }[];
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
      const { patch } = stillAsImported(b.before, b.after, currentSection(item, 'equipment'));
      if (Object.keys(patch).length === 0) continue;
      updateItem(db, ctx, b.itemId, { version: item.version, equipment: patch });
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
