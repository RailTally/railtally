// Bulk edit's "Set for selected items" bar (decided 2026-12-17): pick one field and a value at
// the top, tick the items, press Apply. This works out which items get a change, which already
// have that value, and which can't take it (no car details, or not an owned single item for
// For sale). Each change is then the same item save the table's cells make, so every rule
// stays on the server and in core.

import { type ConditionScale, conditionPickerValue } from '@railtally/shared';
import type { ItemSummary, RefRow } from './queries.ts';

export interface BulkRow extends ItemSummary {
  version: number;
  locationId: string | null;
  equipment: {
    weightG: number | null;
    lengthScaleFt: number | null;
    carTypeId: string | null;
    couplerTypeId: string | null;
    wheelTypeId: string | null;
    wheelDiameterIn: number | null;
    axleLengthId: string | null;
  } | null;
}

export const APPLY_FIELDS = [
  'location',
  'condition',
  'carType',
  'subType',
  'length',
  'coupler',
  'wheels',
  'axle',
  'forSale',
] as const;
export type ApplyField = (typeof APPLY_FIELDS)[number];

/** Sub-type's "No sub-type" choice: items keep their main car type and lose the sub-type. */
export const NO_SUB_TYPE = 'none';

export interface ApplyPlan {
  /** The saves to make, one per item that changes. */
  changes: { row: BulkRow; body: Record<string, unknown> }[];
  /** Items that already have this value. */
  unchanged: number;
  /** Items this field doesn't apply to. */
  notApplicable: number;
}

/**
 * Plans setting `field` to `value` on `rows`. `value` is a list entry id, a condition grade
 * ('7'), 'yes' / 'no' for For sale, a length in scale feet ('40'), or for Sub-type a sub-type's
 * id or NO_SUB_TYPE. Car type sets the main type: an item already of that type keeps its
 * sub-type. Sub-type goes only on items of its car type, or with no car type yet (they get
 * both); an item of another car type is skipped (2026-12-17).
 */
export function planBulkApply(
  rows: BulkRow[],
  field: ApplyField,
  value: string,
  ctx: { scale: ConditionScale; carTypes: RefRow[] },
): ApplyPlan {
  const plan: ApplyPlan = { changes: [], unchanged: 0, notApplicable: 0 };
  const change = (row: BulkRow, same: boolean, body: Record<string, unknown>) => {
    if (same) plan.unchanged++;
    else plan.changes.push({ row, body });
  };
  for (const row of rows) {
    const eq = row.equipment;
    switch (field) {
      case 'location':
        // Counted track has no place or condition of its own (core LOT_COPY_FIELDS; the server
        // refuses them), so skip it here rather than count a refusal as a failure.
        if (row.trackingMode === 'lot') {
          plan.notApplicable++;
          break;
        }
        change(row, row.locationId === value, { locationId: value });
        break;
      case 'condition': {
        if (row.trackingMode === 'lot') {
          plan.notApplicable++;
          break;
        }
        const grade = Number(value);
        change(row, conditionPickerValue(row.conditionGrade, ctx.scale) === grade, { conditionGrade: grade });
        break;
      }
      case 'forSale': {
        if (row.status !== 'owned' || row.trackingMode !== 'unit') {
          plan.notApplicable++;
          break;
        }
        const on = value === 'yes';
        change(row, row.forSale === on, { forSale: on });
        break;
      }
      case 'carType': {
        if (!eq || row.category !== 'rolling_stock') {
          plan.notApplicable++;
          break;
        }
        const current = ctx.carTypes.find((c) => c.id === eq.carTypeId);
        // A type we can't find in the list (not loaded yet) could be a sub-type of the chosen
        // one: skip the item rather than overwrite its sub-type.
        if (eq.carTypeId !== null && !current) {
          plan.notApplicable++;
          break;
        }
        const mainId = current ? ((current.parentId as string | null) ?? current.id) : null;
        change(row, mainId === value, { equipment: { carTypeId: value } });
        break;
      }
      case 'subType': {
        if (!eq || row.category !== 'rolling_stock') {
          plan.notApplicable++;
          break;
        }
        const current = ctx.carTypes.find((c) => c.id === eq.carTypeId);
        // Not in the list (not loaded yet): we can't tell its car type, so leave it.
        if (eq.carTypeId !== null && !current) {
          plan.notApplicable++;
          break;
        }
        const mainId = current ? ((current.parentId as string | null) ?? current.id) : null;
        if (value === NO_SUB_TYPE) {
          if (mainId === null) plan.notApplicable++;
          else change(row, mainId === eq.carTypeId, { equipment: { carTypeId: mainId } });
          break;
        }
        const sub = ctx.carTypes.find((c) => c.id === value);
        const subMain = (sub?.parentId as string | null | undefined) ?? null;
        if (!sub || subMain === null || (mainId !== null && mainId !== subMain)) {
          plan.notApplicable++;
          break;
        }
        change(row, eq.carTypeId === value, { equipment: { carTypeId: value } });
        break;
      }
      case 'length': {
        if (!eq) {
          plan.notApplicable++;
          break;
        }
        const feet = Number(value);
        change(row, eq.lengthScaleFt === feet, { equipment: { lengthScaleFt: feet } });
        break;
      }
      case 'coupler':
      case 'wheels':
      case 'axle': {
        if (!eq) {
          plan.notApplicable++;
          break;
        }
        const key = field === 'coupler' ? 'couplerTypeId' : field === 'wheels' ? 'wheelTypeId' : 'axleLengthId';
        change(row, eq[key] === value, { equipment: { [key]: value } });
        break;
      }
    }
  }
  return plan;
}
