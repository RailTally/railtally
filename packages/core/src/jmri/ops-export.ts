// Export to JMRI OperationsPro (the Ops part of roadmap 4.5, maintainer picks 2026-11-30). The
// person uploads a zip of their operations folder and gets back updated copies to copy into
// JMRI with JMRI closed. RailTally never writes into a live JMRI profile.
//
//   - Cars and engines that are yours (stored link, or a single road + number match): what
//     RailTally knows is written where JMRI says something else: road name and number, car
//     type (only when JMRI's type means a different car type), locomotive model, length,
//     weight (cars, in ounces), colour and built date. Fields RailTally has no value for stay
//     as JMRI has them; operating data (locations, loads, kernels, moves) is never touched.
//   - Owned rolling stock and locomotives JMRI doesn't have can be added (none ticked by
//     default). JMRI needs a road name, number and length, plus a car type (cars) or model
//     (engines); items missing one are listed with the reason. A new engine's type is "Steam"
//     when its model has a Whyte wheel arrangement (4-8-4), otherwise "Diesel".
//   - With no car or engine file yet (a JMRI profile with no cars), the server starts one.
//   - No RailTally ID goes into the Ops files (they have no free field that stays off switch
//     lists); the next import finds the cars by their link or road and number.
// This module only decides what to write; packages/importers edits the XML.

import type { Db } from '@railtally/db';
import { itemEquipment, items, products, roadNames } from '@railtally/db/schema';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { CoreError } from '../errors.ts';
import { hasEquipmentDetails } from '../items/schemas.ts';
import { msg, messageText as T } from '../messages.ts';
import { normalizeName, normalizeRoadNumber } from '../normalize.ts';
import { getReference, resolveReference } from '../reference/service.ts';
import { matchJmriEntries } from './match.ts';
import type { JmriOpsData, JmriOpsImportEntry, JmriOpsKind } from './ops-import.ts';

export interface JmriOpsExportChange {
  field: 'roadName' | 'roadNumber' | 'type' | 'model' | 'length' | 'weight' | 'color' | 'built';
  label: string;
  before: string | null;
  after: string;
}

export interface JmriOpsExportUpdate {
  kind: JmriOpsKind;
  entryId: string;
  itemId: string;
  itemLabel: string;
  /** Attributes to set on the <car>/<engine> start tag. */
  attrs: Record<string, string>;
  changes: JmriOpsExportChange[];
}

export interface JmriOpsExportNew {
  kind: JmriOpsKind;
  itemId: string;
  label: string;
  /** How JMRI will show it (`what` is the car type or loco model), or null when it can't be added. */
  jmri: { id: string; roadName: string; roadNumber: string; what: string; length: string } | null;
  /** Why it can't be added (needs a car type, length…). */
  reason: string | null;
}

export interface JmriOpsExportPlan {
  profile: string;
  updates: JmriOpsExportUpdate[];
  /** Cars and engines that are yours and already match. */
  unchanged: number;
  newCars: JmriOpsExportNew[];
  newEngines: JmriOpsExportNew[];
}

/** A new car in the shape packages/importers writes. */
export interface JmriOpsNewCarOut {
  id: string;
  roadName: string;
  roadNumber: string;
  type: string;
  length: string;
  color: string | null;
  weightOz: string | null;
  built: string | null;
}

/** A new engine in the shape packages/importers writes. */
export interface JmriOpsNewEngineOut {
  id: string;
  roadName: string;
  roadNumber: string;
  model: string;
  /** "Steam" for Whyte wheel arrangements (4-8-4), otherwise "Diesel". */
  type: string;
  length: string;
  built: string | null;
}

const OZ_PER_G = 1 / 28.349523125;

interface ItemRow {
  id: string;
  name: string | null;
  category: string;
  status: string;
  roadNameId: string | null;
  roadName: string | null;
  roadMark: string | null;
  mark: string | null;
  number: string | null;
  productName: string | null;
  productModelId: string | null;
  carTypeId: string | null;
  modelId: string | null;
  lengthScaleFt: number | null;
  weightG: number | null;
  color: string | null;
  builtLabel: string | null;
}

function equipmentItems(db: Db, collectionId: string): ItemRow[] {
  return db
    .select({
      id: items.id,
      name: items.name,
      category: items.category,
      status: items.status,
      roadNameId: items.currentRoadNameId,
      roadName: roadNames.name,
      roadMark: roadNames.reportingMark,
      mark: items.currentReportingMark,
      number: items.currentRoadNumber,
      productName: products.name,
      productModelId: products.prototypeModelId,
      carTypeId: itemEquipment.carTypeId,
      modelId: itemEquipment.prototypeModelId,
      lengthScaleFt: itemEquipment.lengthScaleFt,
      weightG: itemEquipment.weightG,
      color: itemEquipment.color,
      builtLabel: itemEquipment.builtLabel,
    })
    .from(items)
    .leftJoin(products, eq(products.id, items.productId))
    .leftJoin(roadNames, eq(roadNames.id, items.currentRoadNameId))
    .leftJoin(itemEquipment, eq(itemEquipment.itemId, items.id))
    .where(and(eq(items.collectionId, collectionId), ne(items.role, 'pack'), isNull(items.deletedAt)))
    .all()
    .filter((r) => hasEquipmentDetails(r.category));
}

/** Road name as JMRI writes it: the reporting mark when there is one. */
const jmriRoad = (r: ItemRow) => r.mark ?? r.roadMark ?? r.roadName;

const label = (r: ItemRow) => {
  const lettering = [jmriRoad(r), r.number].filter(Boolean).join(' ');
  return `${lettering ? `${lettering} · ` : ''}${r.name ?? r.productName ?? T('common.unnamedItem')}`;
};

/** A length in the file's unit, as JMRI writes it (whole numbers). */
const jmriLength = (ft: number, unit: JmriOpsData['lengthUnit']) =>
  String(Math.round(unit === 'meters' ? ft * 0.3048 : ft));

const jmriWeight = (g: number) => String(Math.round(g * OZ_PER_G * 10) / 10);

const WHYTE = /^\d+(-\d+)+/;

function plan(db: Db, collectionId: string, data: JmriOpsData, profile: string) {
  const unit = data.lengthUnit ?? 'feet';
  const all = equipmentItems(db, collectionId);
  const byId = new Map(all.map((r) => [r.id, r]));
  type CarTypeRef = { name: string; parentId?: string | null; attributes?: { jmri_type?: string } };
  const carTypeRef = (id: string) => getReference(db, collectionId, 'car_type', id) as CarTypeRef;
  // JMRI's type name: the car type's own, else its parent's ("50' boxcar" → Boxcar), else its name.
  const carTypeName = (id: string) => {
    const ct = carTypeRef(id);
    const parent = ct.parentId ? carTypeRef(ct.parentId) : null;
    return ct.attributes?.jmri_type ?? parent?.attributes?.jmri_type ?? ct.name;
  };
  /** JMRI's text already means this car type (itself, its parent, or the name we'd write). */
  const sameCarType = (text: string | null, id: string) => {
    if (!text) return false;
    const resolved = resolveReference(db, collectionId, 'car_type', text)?.id;
    return (
      resolved === id ||
      (resolved !== undefined && resolved === carTypeRef(id).parentId) ||
      normalizeName(text) === normalizeName(carTypeName(id))
    );
  };
  const modelRef = (id: string) =>
    getReference(db, collectionId, 'prototype_model', id) as {
      name: string;
      aliases?: string[] | null;
      attributes?: { wheel_arrangement?: string };
    };
  // JMRI's own engine models use short names ("GP40"): the first alias when there is one.
  const modelText = (id: string) => {
    const m = modelRef(id);
    return m.aliases?.[0] ?? m.name;
  };

  const updates: JmriOpsExportUpdate[] = [];
  let unchanged = 0;
  const represented = new Set<string>();
  for (const kind of ['car', 'engine'] as const) {
    const list: readonly JmriOpsImportEntry[] = kind === 'car' ? data.cars : data.engines;
    const results = matchJmriEntries(
      db,
      collectionId,
      kind === 'car'
        ? { system: 'jmri_ops_car', category: 'rolling_stock' }
        : { system: 'jmri_ops_engine', category: 'locomotive' },
      profile,
      list.map((e) => ({ id: e.id, roadName: e.roadName, roadNumber: e.roadNumber, dccAddress: null })),
    );
    list.forEach((e, i) => {
      const m = (results[i] as (typeof results)[number]).match;
      // An ambiguous entry's candidates aren't offered as new either (they may be this one).
      if (m.kind === 'ambiguous') for (const c of m.candidates) represented.add(c);
      if (m.kind !== 'linked' && m.kind !== 'matched') return;
      const r = byId.get(m.itemId);
      if (!r) return;
      represented.add(r.id);
      const attrs: Record<string, string> = {};
      const changes: JmriOpsExportChange[] = [];
      const set = (field: JmriOpsExportChange['field'], attr: string, before: string | null, after: string) => {
        attrs[attr] = after;
        changes.push({ field, label: T(`jmriOps.label.${field === 'type' ? 'carType' : field}`), before, after });
      };
      const road = jmriRoad(r);
      if (r.roadNameId && road) {
        const same =
          (e.roadName && resolveReference(db, collectionId, 'road_name', e.roadName)?.id === r.roadNameId) ||
          normalizeName(e.roadName) === normalizeName(road);
        if (!same) set('roadName', 'roadName', e.roadName, road);
      }
      if (r.number && normalizeRoadNumber(r.number) !== normalizeRoadNumber(e.roadNumber)) {
        set('roadNumber', 'roadNumber', e.roadNumber, r.number.trim());
      }
      if (kind === 'car' && r.carTypeId) {
        if (!sameCarType(e.type, r.carTypeId)) set('type', 'type', e.type, carTypeName(r.carTypeId));
      }
      const modelId = r.modelId ?? r.productModelId;
      if (kind === 'engine' && modelId) {
        const same = e.model && resolveReference(db, collectionId, 'prototype_model', e.model)?.id === modelId;
        if (!same) set('model', 'model', e.model, modelText(modelId));
      }
      if (r.lengthScaleFt !== null) {
        const len = jmriLength(r.lengthScaleFt, unit);
        if (e.length === null || String(Math.round(e.length)) !== len) {
          set('length', 'length', e.length === null ? null : String(e.length), len);
        }
      }
      if (kind === 'car' && r.weightG !== null && unit !== 'meters') {
        const oz = jmriWeight(r.weightG);
        if (e.weightOz === null || Math.abs(e.weightOz - Number(oz)) >= 0.05) {
          set('weight', 'weight', e.weightOz === null ? null : String(e.weightOz), oz);
        }
      }
      if (kind === 'car' && r.color && normalizeName(r.color) !== normalizeName(e.color)) {
        set('color', 'color', e.color, r.color);
      }
      if (r.builtLabel && r.builtLabel.trim() !== (e.built ?? '').trim()) {
        set('built', 'built', e.built, r.builtLabel.trim());
      }
      if (changes.length) updates.push({ kind, entryId: e.id, itemId: r.id, itemLabel: label(r), attrs, changes });
      else unchanged++;
    });
  }

  /** Owned items of one category JMRI doesn't have, with what JMRI needs checked. */
  const missing = <O>(
    kind: JmriOpsKind,
    existing: readonly JmriOpsImportEntry[],
    needs: (r: ItemRow) => string | null,
    build: (r: ItemRow, base: { id: string; roadName: string; roadNumber: string; length: string }) => O,
    what: (o: O) => string,
  ) => {
    const takenIds = new Set(existing.map((c) => c.id.toLowerCase()));
    const takenLettering = new Set(
      existing.map((c) => `${normalizeName(c.roadName)}|${normalizeRoadNumber(c.roadNumber)}`),
    );
    const out: (JmriOpsExportNew & { out: O | null })[] = [];
    const category = kind === 'car' ? 'rolling_stock' : 'locomotive';
    for (const r of all
      .filter((x) => x.category === category && x.status === 'owned' && !represented.has(x.id))
      .sort((a, b) => label(a).localeCompare(label(b)))) {
      const road = jmriRoad(r);
      const number = r.number?.trim() ?? '';
      let reason: string | null = null;
      if (!road) reason = T('jmriOps.cantAdd.noRoad');
      else if (!number) reason = T('jmriOps.cantAdd.noNumber');
      else reason = needs(r);
      if (!reason && r.lengthScaleFt === null) reason = T('jmriOps.cantAdd.noLength');
      const id = `${road ?? ''}${number}`;
      const lettering = `${normalizeName(road)}|${normalizeRoadNumber(number)}`;
      if (!reason && (takenIds.has(id.toLowerCase()) || takenLettering.has(lettering))) {
        reason = T(kind === 'car' ? 'jmriOps.cantAdd.sameNumber' : 'jmriOps.cantAdd.sameNumberEngine');
      }
      let built: O | null = null;
      if (!reason && road && r.lengthScaleFt !== null) {
        takenIds.add(id.toLowerCase());
        takenLettering.add(lettering);
        built = build(r, { id, roadName: road, roadNumber: number, length: jmriLength(r.lengthScaleFt, unit) });
      }
      out.push({
        kind,
        itemId: r.id,
        label: label(r),
        jmri: built
          ? {
              id,
              roadName: road as string,
              roadNumber: number,
              what: what(built),
              length: jmriLength(r.lengthScaleFt as number, unit),
            }
          : null,
        reason,
        out: built,
      });
    }
    return out;
  };

  const newCars = missing<JmriOpsNewCarOut>(
    'car',
    data.cars,
    (r) => (r.carTypeId ? null : T('jmriOps.cantAdd.noType')),
    (r, base) => ({
      ...base,
      type: carTypeName(r.carTypeId as string),
      color: r.color,
      weightOz: r.weightG !== null && unit !== 'meters' ? jmriWeight(r.weightG) : null,
      built: r.builtLabel,
    }),
    (o) => o.type,
  );
  const newEngines = missing<JmriOpsNewEngineOut>(
    'engine',
    data.engines,
    (r) => ((r.modelId ?? r.productModelId) ? null : T('jmriOps.cantAdd.noModel')),
    (r, base) => {
      const modelId = (r.modelId ?? r.productModelId) as string;
      const wheels = modelRef(modelId).attributes?.wheel_arrangement?.trim() ?? '';
      return {
        ...base,
        model: modelText(modelId),
        type: WHYTE.test(wheels) ? 'Steam' : 'Diesel',
        built: r.builtLabel,
      };
    },
    (o) => `${o.model} (${o.type})`,
  );
  return { updates, unchanged, newCars, newEngines };
}

const strip = <O, N extends { out: O }>(list: N[]) => list.map(({ out: _o, ...n }) => n);

export function planJmriOpsExport(
  db: Db,
  collectionId: string,
  data: JmriOpsData,
  opts: { profile?: string } = {},
): JmriOpsExportPlan {
  const profile = (opts.profile ?? '').trim();
  const p = plan(db, collectionId, data, profile);
  return {
    profile,
    updates: p.updates,
    unchanged: p.unchanged,
    newCars: strip(p.newCars),
    newEngines: strip(p.newEngines),
  };
}

/** The edits and new items to write. `include` lists the new cars and engines (item IDs) to add. */
export function prepareJmriOpsExport(
  db: Db,
  collectionId: string,
  data: JmriOpsData,
  opts: { profile?: string; include?: string[] | null } = {},
): { plan: JmriOpsExportPlan; newCars: JmriOpsNewCarOut[]; newEngines: JmriOpsNewEngineOut[] } {
  const profile = (opts.profile ?? '').trim();
  const p = plan(db, collectionId, data, profile);
  const include = new Set(opts.include ?? []);
  const offered = [...p.newCars, ...p.newEngines];
  for (const id of include) {
    if (!offered.some((n) => n.itemId === id && n.out))
      throw new CoreError('validation_failed', msg('jmriOps.notOffered'));
  }
  const newCars = p.newCars.filter((n) => include.has(n.itemId) && n.out).map((n) => n.out as JmriOpsNewCarOut);
  const newEngines = p.newEngines
    .filter((n) => include.has(n.itemId) && n.out)
    .map((n) => n.out as JmriOpsNewEngineOut);
  if (!p.updates.length && !newCars.length && !newEngines.length) {
    throw new CoreError('validation_failed', msg('jmriOps.nothingToExport'));
  }
  return {
    plan: {
      profile,
      updates: p.updates,
      unchanged: p.unchanged,
      newCars: strip(p.newCars),
      newEngines: strip(p.newEngines),
    },
    newCars,
    newEngines,
  };
}
