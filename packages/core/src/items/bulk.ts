// Rows for the bulk edit table (decided 2026-11-27): the Items list's rows plus what the
// table edits (weight, length, car type, couplers, wheels, axle length, location,
// condition) and each item's version, so every cell can save on its own through
// updateItem. Sets themselves are left out (their items are listed).

import type { Db } from '@railtally/db';
import { itemEquipment } from '@railtally/db/schema';
import { inArray } from 'drizzle-orm';
import type { ItemListOptions } from './service.ts';
import { listItems } from './service.ts';
import { type ItemSummary, listItemSummaries } from './summaries.ts';

export interface BulkEquipment {
  weightG: number | null;
  lengthScaleFt: number | null;
  carTypeId: string | null;
  couplerTypeId: string | null;
  wheelTypeId: string | null;
  wheelDiameterIn: number | null;
  axleLengthId: string | null;
}

export interface BulkRow extends ItemSummary {
  version: number;
  locationId: string | null;
  /** Null for items without car details (structures, track, accessories...). */
  equipment: BulkEquipment | null;
}

export function listItemsForBulk(db: Db, collectionId: string, opts: ItemListOptions = {}): BulkRow[] {
  const summaries = listItemSummaries(db, collectionId, opts).filter((s) => s.role !== 'pack');
  const rows = new Map(listItems(db, collectionId, opts).map((r) => [r.id, r]));
  const ids = summaries.map((s) => s.id);
  const equipment = new Map<string, BulkEquipment>();
  for (let i = 0; i < ids.length; i += 500) {
    for (const e of db
      .select()
      .from(itemEquipment)
      .where(inArray(itemEquipment.itemId, ids.slice(i, i + 500)))
      .all()) {
      equipment.set(e.itemId, {
        weightG: e.weightG,
        lengthScaleFt: e.lengthScaleFt,
        carTypeId: e.carTypeId,
        couplerTypeId: e.couplerTypeId,
        wheelTypeId: e.wheelTypeId,
        wheelDiameterIn: e.wheelDiameterIn,
        axleLengthId: e.axleLengthId,
      });
    }
  }
  return summaries.map((s) => {
    const r = rows.get(s.id);
    return {
      ...s,
      version: r?.version ?? 1,
      locationId: r?.locationId ?? null,
      equipment: equipment.get(s.id) ?? null,
    };
  });
}
