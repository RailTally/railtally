// Input shapes for items and their per-category detail records.

import {
  ACQUISITION_TYPES,
  BUILD_STATES,
  CAPACITY_UNITS,
  CATEGORIES,
  CONDITION_MAX,
  CONDITION_MIN,
  CONSTRUCTIONS,
  COST_STATUSES,
  DCC_STATUSES,
  DECODER_INSTALLS,
  DRAFT_SOURCES,
  ITEM_STATUSES,
  PARTS_COMPLETENESS,
  TRACKING_MODES,
} from '@railtally/shared';
import { z } from 'zod';
import { id, money } from '../common.ts';
import type { ReferenceKind } from '../reference/registry.ts';
import { customFields, fuzzyDate, isoDate, reportingMark, text } from '../validation.ts';

const grade = z.number().int().min(CONDITION_MIN).max(CONDITION_MAX);

export const EquipmentInput = z
  .strictObject({
    carTypeId: id.nullable(),
    prototypeModelId: id.nullable(),
    lengthScaleFt: z.number().positive().max(200).nullable(),
    weightG: z.number().positive().max(100_000).nullable(),
    color: text(40).nullable(),
    builtLabel: text(40).nullable(),
    capacity: z.number().int().positive().max(10_000_000).nullable(),
    capacityUnit: z.enum(CAPACITY_UNITS).nullable(),
    axleCount: z.number().int().min(0).max(40).nullable(),
    couplerTypeId: id.nullable(),
    couplersConverted: z.boolean(),
    couplerHeightChecked: z.boolean(),
    wheelTypeId: id.nullable(),
    wheelDiameterIn: z.number().int().min(10).max(60).nullable(),
    axleLengthId: id.nullable(),
    resistorWheels: z.boolean(),
    minRadiusMm: z.number().positive().max(100_000).nullable(),
  })
  .partial();

export const LocomotiveInput = z
  .strictObject({
    dccStatus: z.enum(DCC_STATUSES).nullable(),
    decoderModelId: id.nullable(),
    decoderInstall: z.enum(DECODER_INSTALLS).nullable(),
    shortAddress: z.number().int().min(1).max(127).nullable(),
    longAddress: z.number().int().min(1).max(10_239).nullable(),
    consistAddress: z.number().int().min(1).max(127).nullable(),
    lighting: z.array(z.string().max(40)).max(20),
    functionLabels: z.record(z.string().regex(/^F\d{1,2}$/), z.string().max(40)),
    driveNote: text(500).nullable(),
  })
  .partial();

export const StructureInput = z
  .strictObject({
    buildState: z.enum(BUILD_STATES).nullable(),
    construction: z.enum(CONSTRUCTIONS).nullable(),
    partsComplete: z.enum(PARTS_COMPLETENESS).nullable(),
    footprintWMm: z.number().positive().max(100_000).nullable(),
    footprintDMm: z.number().positive().max(100_000).nullable(),
    lighted: z.boolean(),
  })
  .partial();

export const ElectronicsInput = z
  .strictObject({
    roleId: id.nullable(),
    firmwareVersion: text(60).nullable(),
    firmwareCheckedOn: isoDate.nullable(),
    hardwareRevision: text(60).nullable(),
    warrantyUntilOn: isoDate.nullable(),
  })
  .partial();

/** Which detail records each category may have. */
export const DETAILS_FOR_CATEGORY: Record<
  (typeof CATEGORIES)[number],
  ('equipment' | 'locomotive' | 'structure' | 'electronics')[]
> = {
  locomotive: ['equipment', 'locomotive'],
  rolling_stock: ['equipment'],
  structure: ['structure'],
  electronics: ['electronics'],
  track: [],
  scenery: [],
  vehicle: [],
  figure: [],
  accessory: [],
};

/**
 * Whether a category has car/engine details (wheels, couplers, capacity...). The one rule for the
 * spreadsheet import, the Ops and CSV exports and what can carry a load (TS-9).
 */
export function hasEquipmentDetails(category: string): boolean {
  return (DETAILS_FOR_CATEGORY[category as keyof typeof DETAILS_FOR_CATEGORY] ?? []).includes('equipment');
}

/** Reference links inside detail records. */
export const DETAIL_LINKS: Record<string, Record<string, ReferenceKind>> = {
  equipment: {
    carTypeId: 'car_type',
    prototypeModelId: 'prototype_model',
    couplerTypeId: 'coupler_type',
    wheelTypeId: 'wheel_type',
    axleLengthId: 'axle_length',
  },
  locomotive: { decoderModelId: 'decoder_model' },
  structure: {},
  electronics: { roleId: 'electronics_role' },
};

const ITEM_FIELDS = {
  category: z.enum(CATEGORIES),
  productId: id.nullable(),
  name: text(200).nullable(),
  trackingMode: z.enum(TRACKING_MODES),
  draftSource: z.enum(DRAFT_SOURCES).nullable(),
  eta: fuzzyDate.nullable(),
  wishlistMaxPrice: money.nullable(),
  wishlistPriority: z.number().int().min(1).max(9).nullable(),
  deliveredRoadNameId: id.nullable(),
  deliveredRoadNumber: text(40).nullable(),
  /** Mark as lettered when it isn't the road name's own (decided 2026-11-26); null = the road's. */
  deliveredReportingMark: reportingMark.nullable(),
  currentRoadNameId: id.nullable(),
  currentRoadNumber: text(40).nullable(),
  currentReportingMark: reportingMark.nullable(),
  currentPaintSchemeId: id.nullable(),
  conditionGrade: grade.nullable(),
  conditionNote: text(1000).nullable(),
  packagingTypeId: id.nullable(),
  boxConditionGrade: grade.nullable(),
  locationId: id.nullable(),
  ownerMemberId: id.nullable(),
  serialNumber: text(80).nullable(),
  /** Scanned off the box, not yet confirmed (3.5): see confirmBoxBarcode. */
  boxBarcode: text(40).nullable(),
  acquisitionType: z.enum(ACQUISITION_TYPES),
  acquired: fuzzyDate.nullable(),
  costStatus: z.enum(COST_STATUSES),
  estimatedCost: money.nullable(),
  /** What it cost when it isn't on a purchase order; an order line takes over. */
  pricePaid: money.nullable(),
  forSale: z.boolean(),
  askingPrice: money.nullable(),
  /** A short public line for a sale sheet; kept only while for sale (FS1). */
  saleNote: text(300).nullable(),
  mountedOnItemId: id.nullable(),
  notes: text(10_000).nullable(),
  customFields,
  tagIds: z.array(id).max(50),
  equipment: EquipmentInput,
  locomotive: LocomotiveInput,
  structure: StructureInput,
  electronics: ElectronicsInput,
};

/**
 * What a counted track item (`tracking_mode = 'lot'`) never has (§13 2026-12-11 "Counted track"):
 * it is only what the piece is. Price, date, condition and place belong to each purchase or
 * live in its buckets; a lot is put up for sale through its movement flags.
 */
export const LOT_COPY_FIELDS = [
  'conditionGrade',
  'conditionNote',
  'packagingTypeId',
  'boxConditionGrade',
  'locationId',
  'serialNumber',
  'boxBarcode',
  'acquired',
  'estimatedCost',
  'pricePaid',
] as const satisfies readonly (keyof typeof ITEM_FIELDS)[];

export const CreateItem = z.strictObject({ ...ITEM_FIELDS, status: z.enum(ITEM_STATUSES) }).partial();

/** Status is changed only through changeItemStatus, never a plain edit. */
export const UpdateItem = z
  .strictObject({ version: z.number().int().positive(), ...ITEM_FIELDS })
  .omit({ category: true, trackingMode: true, draftSource: true })
  .partial()
  .required({ version: true });

export const ChangeStatus = z.strictObject({
  to: z.enum(ITEM_STATUSES),
  version: z.number().int().positive(),
  effectiveOn: isoDate.optional(),
  reason: text(500).optional(),
  /** Packs: also move children that were in the same status. */
  cascade: z.boolean().optional(),
  /**
   * Loads riding on it (and on a set's items) that were in the same status: `follow` (the
   * default) moves them too; `stay` leaves them, and a car leaving the collection then lets
   * them go (unlinked). §13 2026-12-11.
   */
  loads: z.enum(['follow', 'stay']).optional(),
  /** Moving to `draft` from a status that has none (a wishlist item bought at a show). */
  draftSource: z.enum(DRAFT_SOURCES).optional(),
});

/** Undo the item's latest status change. `eventId` must be that change, so a stale screen can't undo the wrong one. */
export const UndoStatusChange = z.strictObject({
  version: z.number().int().positive(),
  eventId: z.string().min(1).max(100),
});

export type CreateItemInput = z.infer<typeof CreateItem>;
export type UpdateItemInput = z.infer<typeof UpdateItem>;

export const ITEM_LINKS: Record<string, ReferenceKind> = {
  deliveredRoadNameId: 'road_name',
  currentRoadNameId: 'road_name',
  currentPaintSchemeId: 'paint_scheme',
  packagingTypeId: 'packaging_type',
  locationId: 'location',
};
