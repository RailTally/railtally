// Reports (roadmap 2.12, decided 2026-11-26: one Reports page with three tabs).
//
//  - Duplicate road numbers: owned or preordered items lettered the same (the item's own
//    reporting mark, else its road name's mark, else the road name) with the same current
//    road number. Identical cars bought as a group show up here too, which is the point:
//    you can see which ones still need renumbering.
//  - Underweight cars (NMRA RP-20.1): rolling stock lighter than the recommended weight for
//    its body length (table in RP_20_1 below: O, On3, S, Sn3, HO, HOn3, TT, N). Length is
//    stored in scale feet and converted with the scale's ratio. Scales the table doesn't list
//    (Z, Nn3, OO, G, Gauge 1) aren't judged; cars without a weight or length are counted.
//  - Wheelset planner: owned rolling stock still on plastic wheels, grouped by wheel
//    diameter and axle length, with how many wheelsets (one per axle) a swap would take.
//    Axle count defaults to 4 when not recorded, and those cars are counted separately.

import type { Db } from '@railtally/db';
import { itemEquipment, items, products, referenceValues, roadNames, scales } from '@railtally/db/schema';
import type { ItemStatus } from '@railtally/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { messageText } from './messages.ts';
import { GRAMS_PER_OZ, MM_PER_IN } from './units.ts';

export interface ReportItem {
  itemId: string;
  name: string;
  road: string | null;
  roadNumber: string | null;
}

/**
 * RP-20.1's table (revised Jan. 1990): initial ounces + ounces per inch of car body length,
 * by scale ratio, standard and narrow gauge separately. RP-20.1 lists On3, Sn3 and HOn3; other
 * narrow gauges at the same ratio (On30, HOn30) use that row as the nearest match (decided
 * 2026-11-28). N covers US, Japanese and British N (1:160, 1:150, 1:148).
 */
const RP_20_1: { ratios: number[]; narrow: boolean; initial: number; perInch: number }[] = [
  { ratios: [48], narrow: false, initial: 5, perInch: 1 }, // O
  { ratios: [48], narrow: true, initial: 1.5, perInch: 0.75 }, // On3
  { ratios: [64], narrow: false, initial: 2, perInch: 0.5 }, // S
  { ratios: [64], narrow: true, initial: 1, perInch: 0.5 }, // Sn3
  { ratios: [87], narrow: false, initial: 1, perInch: 0.5 }, // HO
  { ratios: [87], narrow: true, initial: 0.75, perInch: 0.375 }, // HOn3
  { ratios: [120], narrow: false, initial: 0.75, perInch: 0.375 }, // TT
  { ratios: [160, 150, 148], narrow: false, initial: 0.5, perInch: 0.15 }, // N
];

/** RP-20.1 recommended weight in ounces for a car body this many model inches long, or null. */
export function recommendedWeightOz(
  scale: { ratio: number; trackGaugeKind?: string | null },
  lengthIn: number,
): number | null {
  const narrow = scale.trackGaugeKind === 'narrow';
  const row = RP_20_1.find((r) => r.narrow === narrow && r.ratios.includes(scale.ratio));
  return row ? row.initial + row.perInch * lengthIn : null;
}

function itemRows(db: Db, collectionId: string, status: ItemStatus[]) {
  return db
    .select({
      id: items.id,
      category: items.category,
      itemName: items.name,
      productName: products.name,
      roadNameId: items.currentRoadNameId,
      roadNumber: items.currentRoadNumber,
      roadNumberNorm: items.currentRoadNumberNorm,
      letteredMark: items.currentReportingMark,
      scaleId: products.scaleId,
      role: items.role,
    })
    .from(items)
    .leftJoin(products, eq(products.id, items.productId))
    .where(and(eq(items.collectionId, collectionId), isNull(items.deletedAt), inArray(items.status, status)))
    .all();
}

function roadInfo(db: Db, ids: string[]) {
  if (!ids.length) return new Map<string, { name: string; mark: string | null }>();
  return new Map(
    db
      .select({ id: roadNames.id, name: roadNames.name, mark: roadNames.reportingMark })
      .from(roadNames)
      .where(inArray(roadNames.id, ids))
      .all()
      .map((r) => [r.id, { name: r.name, mark: r.mark }]),
  );
}

const nameOf = (r: { itemName: string | null; productName: string | null }) =>
  r.itemName ?? r.productName ?? messageText('common.unnamedItem');

// --- Duplicate road numbers ----------------------------------------------------------

export interface DuplicateGroup {
  /** What the cars are lettered as, e.g. "NS 76430". */
  label: string;
  items: ReportItem[];
}

export function duplicateRoadNumbers(db: Db, collectionId: string): DuplicateGroup[] {
  const rows = itemRows(db, collectionId, ['owned', 'preordered']).filter((r) => r.roadNumberNorm && r.role !== 'pack');
  const roads = roadInfo(db, [...new Set(rows.map((r) => r.roadNameId).filter((x): x is string => !!x))]);
  const groups = new Map<string, { label: string; items: ReportItem[] }>();
  for (const r of rows) {
    const road = r.roadNameId ? roads.get(r.roadNameId) : undefined;
    const mark = r.letteredMark ?? road?.mark ?? null;
    const lettering = mark ?? road?.name ?? null;
    if (!lettering) continue; // a number with no road isn't comparable
    const key = `${(mark ?? `road:${r.roadNameId}`).toUpperCase()}|${r.roadNumberNorm}`;
    const g = groups.get(key) ?? { label: `${lettering} ${r.roadNumber ?? ''}`.trim(), items: [] };
    g.items.push({ itemId: r.id, name: nameOf(r), road: road?.name ?? null, roadNumber: r.roadNumber });
    groups.set(key, g);
  }
  return [...groups.values()]
    .filter((g) => g.items.length > 1)
    .sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label));
}

// --- Underweight cars --------------------------------------------------------------------

export interface WeightRow extends ReportItem {
  scale: string;
  lengthIn: number;
  weightOz: number;
  recommendedOz: number;
  /** Ounces to add. */
  shortOz: number;
  /** The same in metric, rounded from the exact values (not from the rounded ounces). */
  lengthMm: number;
  weightG: number;
  recommendedG: number;
  shortG: number;
}

export interface WeightReport {
  underweight: WeightRow[];
  /** Cars that meet RP-20.1. */
  ok: number;
  /** Cars with no weight or no length recorded. */
  notWeighed: number;
  /** Cars in a scale RP-20.1 (as implemented here) doesn't cover. */
  otherScale: number;
}

export function underweightCars(db: Db, collectionId: string): WeightReport {
  const rows = itemRows(db, collectionId, ['owned']).filter((r) => r.category === 'rolling_stock' && r.role !== 'pack');
  const out: WeightReport = { underweight: [], ok: 0, notWeighed: 0, otherScale: 0 };
  if (!rows.length) return out;
  const equip = new Map(
    db
      .select({ itemId: itemEquipment.itemId, lengthFt: itemEquipment.lengthScaleFt, weightG: itemEquipment.weightG })
      .from(itemEquipment)
      .where(
        inArray(
          itemEquipment.itemId,
          rows.map((r) => r.id),
        ),
      )
      .all()
      .map((e) => [e.itemId, e]),
  );
  const scaleIds = [...new Set(rows.map((r) => r.scaleId).filter((x): x is string => !!x))];
  const scaleById = new Map(
    scaleIds.length
      ? db
          .select({ id: scales.id, name: scales.name, ratio: scales.ratio, trackGaugeKind: scales.trackGaugeKind })
          .from(scales)
          .where(inArray(scales.id, scaleIds))
          .all()
          .map((s) => [s.id, s])
      : [],
  );
  const roads = roadInfo(db, [...new Set(rows.map((r) => r.roadNameId).filter((x): x is string => !!x))]);
  for (const r of rows) {
    const e = equip.get(r.id);
    const scale = r.scaleId ? scaleById.get(r.scaleId) : undefined;
    if (!e?.weightG || !e.lengthFt || !scale) {
      out.notWeighed++;
      continue;
    }
    const lengthIn = (e.lengthFt * 12) / scale.ratio;
    const rec = recommendedWeightOz(scale, lengthIn);
    if (rec === null) {
      out.otherScale++;
      continue;
    }
    const weightOz = e.weightG / GRAMS_PER_OZ;
    if (weightOz + 1e-9 >= rec) {
      out.ok++;
      continue;
    }
    const road = r.roadNameId ? roads.get(r.roadNameId) : undefined;
    out.underweight.push({
      itemId: r.id,
      name: nameOf(r),
      road: road?.name ?? null,
      roadNumber: r.roadNumber,
      scale: scale.name,
      lengthIn: Math.round(lengthIn * 100) / 100,
      weightOz: Math.round(weightOz * 100) / 100,
      recommendedOz: Math.round(rec * 100) / 100,
      shortOz: Math.round((rec - weightOz) * 100) / 100,
      lengthMm: Math.round(lengthIn * MM_PER_IN),
      weightG: Math.round(e.weightG * 10) / 10,
      recommendedG: Math.round(rec * GRAMS_PER_OZ * 10) / 10,
      shortG: Math.round((rec * GRAMS_PER_OZ - e.weightG) * 10) / 10,
    });
  }
  out.underweight.sort((a, b) => b.shortOz - a.shortOz);
  return out;
}

// --- Wheelset planner ---------------------------------------------------------------------

export interface WheelsetGroup {
  wheelDiameterIn: number | null;
  axleLength: string | null;
  cars: number;
  /** Wheelsets to buy (one per axle). */
  wheelsets: number;
  /** Cars whose axle count wasn't recorded (counted as 4). */
  assumedAxles: number;
  items: ReportItem[];
}

export function wheelsetPlanner(db: Db, collectionId: string): { groups: WheelsetGroup[]; unknownWheels: number } {
  const rows = itemRows(db, collectionId, ['owned']).filter((r) => r.category === 'rolling_stock' && r.role !== 'pack');
  if (!rows.length) return { groups: [], unknownWheels: 0 };
  const equip = db
    .select()
    .from(itemEquipment)
    .where(
      inArray(
        itemEquipment.itemId,
        rows.map((r) => r.id),
      ),
    )
    .all();
  const refIds = [...new Set(equip.flatMap((e) => [e.wheelTypeId, e.axleLengthId]).filter((x): x is string => !!x))];
  const refName = new Map(
    refIds.length
      ? db
          .select({ id: referenceValues.id, name: referenceValues.name })
          .from(referenceValues)
          .where(inArray(referenceValues.id, refIds))
          .all()
          .map((v) => [v.id, v.name])
      : [],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const roads = roadInfo(db, [...new Set(rows.map((r) => r.roadNameId).filter((x): x is string => !!x))]);
  const groups = new Map<string, WheelsetGroup>();
  let unknownWheels = rows.length - equip.length;
  for (const e of equip) {
    const wheel = e.wheelTypeId ? refName.get(e.wheelTypeId) : undefined;
    if (!wheel) {
      unknownWheels++;
      continue;
    }
    if (!/plastic/i.test(wheel)) continue;
    const axleLength = e.axleLengthId ? (refName.get(e.axleLengthId) ?? null) : null;
    const key = `${e.wheelDiameterIn ?? ''}|${axleLength ?? ''}`;
    const g = groups.get(key) ?? {
      wheelDiameterIn: e.wheelDiameterIn,
      axleLength,
      cars: 0,
      wheelsets: 0,
      assumedAxles: 0,
      items: [],
    };
    const r = byId.get(e.itemId);
    if (!r) continue;
    g.cars++;
    g.wheelsets += e.axleCount ?? 4;
    if (e.axleCount == null) g.assumedAxles++;
    const road = r.roadNameId ? roads.get(r.roadNameId) : undefined;
    g.items.push({ itemId: r.id, name: nameOf(r), road: road?.name ?? null, roadNumber: r.roadNumber });
    groups.set(key, g);
  }
  return { groups: [...groups.values()].sort((a, b) => b.wheelsets - a.wheelsets), unknownWheels };
}
