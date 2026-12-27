// §5 Holdings — what you have

import {
  ACQUISITION_TYPES,
  BUILD_STATES,
  CAPACITY_UNITS,
  CATEGORIES,
  CONDITION_MAX,
  CONDITION_MIN,
  CONSTRUCTIONS,
  COST_STATUSES,
  DATE_PRECISIONS,
  DCC_STATUSES,
  DECODER_INSTALLS,
  DRAFT_SOURCES,
  ITEM_EVENT_KINDS,
  ITEM_ROLES,
  ITEM_STATUSES,
  MODIFICATION_KINDS,
  MOVEMENT_REASONS,
  PARTS_COMPLETENESS,
  PERFORMERS,
  TRACK_BUCKETS,
  TRACK_FLAGS,
  TRACKING_MODES,
} from '@railtally/shared';
import { sql } from 'drizzle-orm';
import { type AnySQLiteColumn, index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { collections, members, standardColumns, users } from './accounts.ts';
import { products } from './catalog.ts';
import { autoChecks, bool, createdAt, id, type JsonObject, json, moneyPair, rule } from './helpers.ts';
import { orderLines } from './money.ts';
import { locations, referenceValues, roadNames } from './reference.ts';

const grade = (c: AnySQLiteColumn) =>
  sql`${c} between ${sql.raw(String(CONDITION_MIN))} and ${sql.raw(String(CONDITION_MAX))}`;

export const items = sqliteTable(
  'items',
  {
    ...standardColumns(),
    // Identity
    category: text({ enum: CATEGORIES }).notNull(),
    productId: text().references(() => products.id),
    name: text(),
    trackingMode: text({ enum: TRACKING_MODES }).notNull().default('unit'),
    role: text({ enum: ITEM_ROLES }).notNull().default('normal'),
    partOfItemId: text().references((): AnySQLiteColumn => items.id),
    costWeight: integer().notNull().default(1),
    mountedOnItemId: text().references((): AnySQLiteColumn => items.id),
    // Lifecycle
    status: text({ enum: ITEM_STATUSES }).notNull(),
    statusChangedAt: integer().notNull(),
    draftSource: text({ enum: DRAFT_SOURCES }),
    etaOn: text(),
    etaPrecision: text({ enum: DATE_PRECISIONS }),
    wishlistMaxPriceMinor: integer(),
    wishlistCurrency: text(),
    wishlistPriority: integer(),
    // As delivered
    deliveredRoadNameId: text().references(() => roadNames.id),
    deliveredRoadNumber: text(),
    /** Mark as lettered when it differs from the road name's own; null = the road's mark. */
    deliveredReportingMark: text(),
    deliveredRoadNumberNorm: text(),
    // As it is now (changed only through modifications)
    currentRoadNameId: text().references(() => roadNames.id),
    currentRoadNumber: text(),
    currentReportingMark: text(),
    currentRoadNumberNorm: text(),
    currentPaintSchemeId: text().references(() => referenceValues.id),
    isWeathered: bool(),
    // Condition & storage
    conditionGrade: integer(),
    conditionNote: text(),
    packagingTypeId: text().references(() => referenceValues.id),
    boxConditionGrade: integer(),
    locationId: text().references(() => locations.id),
    ownerMemberId: text().references(() => members.id),
    serialNumber: text(),
    /** A barcode scanned off the box (show mode), not yet confirmed as this item's product's (3.5). */
    boxBarcode: text(),
    // Acquisition & cost
    acquisitionType: text({ enum: ACQUISITION_TYPES }).notNull().default('purchase'),
    acquiredOn: text(),
    acquiredPrecision: text({ enum: DATE_PRECISIONS }),
    costStatus: text({ enum: COST_STATUSES }).notNull().default('unknown'),
    // What it cost when it isn't on a purchase order (typed on the item or imported); an
    // order line, when there is one, takes over (decided 2026-11-26).
    pricePaidMinor: integer(),
    pricePaidCurrency: text(),
    estimatedCostMinor: integer(),
    estimatedCostCurrency: text(),
    // Selling
    forSale: bool(),
    askingPriceMinor: integer(),
    askingCurrency: text(),
    /** A short public line for a sale sheet; only while for sale (FS1, decided 2026-12-14). */
    saleNote: text(),
    // Other
    notes: text(),
    customFields: json<JsonObject>()
      .notNull()
      .$defaultFn(() => ({})),
  },
  (t) => [
    ...autoChecks('items', t),
    rule('items', 'pack_is_unit', sql`${t.role} <> 'pack' or ${t.trackingMode} = 'unit'`),
    rule('items', 'draft_has_source', sql`(${t.status} = 'draft') = (${t.draftSource} is not null)`),
    rule('items', 'condition_grade', grade(t.conditionGrade)),
    rule('items', 'box_condition_grade', grade(t.boxConditionGrade)),
    rule('items', 'cost_weight', sql`${t.costWeight} >= 0`),
    rule('items', 'not_own_pack', sql`${t.partOfItemId} <> ${t.id}`),
    rule('items', 'not_mounted_on_self', sql`${t.mountedOnItemId} <> ${t.id}`),
    moneyPair('items', t.wishlistMaxPriceMinor, t.wishlistCurrency),
    moneyPair('items', t.estimatedCostMinor, t.estimatedCostCurrency),
    moneyPair('items', t.pricePaidMinor, t.pricePaidCurrency),
    moneyPair('items', t.askingPriceMinor, t.askingCurrency),
    index('items_status_idx').on(t.collectionId, t.status, t.category),
    index('items_current_number_idx').on(t.collectionId, t.currentRoadNumberNorm),
    index('items_delivered_number_idx').on(t.collectionId, t.deliveredRoadNumberNorm),
    index('items_product_idx').on(t.productId),
    index('items_part_of_idx').on(t.partOfItemId),
    index('items_mounted_on_idx').on(t.mountedOnItemId),
    index('items_location_idx').on(t.locationId),
  ],
);

export const itemTags = sqliteTable(
  'item_tags',
  {
    itemId: text()
      .notNull()
      .references(() => items.id),
    tagId: text()
      .notNull()
      .references(() => referenceValues.id),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.tagId] }), index('item_tags_tag_idx').on(t.tagId)],
);

/** Locomotives AND rolling stock: the fields JMRI rosters share. */
export const itemEquipment = sqliteTable(
  'item_equipment',
  {
    itemId: text()
      .primaryKey()
      .references(() => items.id),
    carTypeId: text().references(() => referenceValues.id),
    prototypeModelId: text().references(() => referenceValues.id),
    lengthScaleFt: real(),
    weightG: real(),
    color: text(),
    builtLabel: text(),
    capacity: integer(),
    capacityUnit: text({ enum: CAPACITY_UNITS }),
    axleCount: integer(),
    couplerTypeId: text().references(() => referenceValues.id),
    couplersConverted: bool(),
    couplerHeightChecked: bool(),
    wheelTypeId: text().references(() => referenceValues.id),
    wheelDiameterIn: integer(),
    axleLengthId: text().references(() => referenceValues.id),
    resistorWheels: bool(),
    minRadiusMm: real(),
  },
  (t) => [...autoChecks('item_equipment', t)],
);

export const itemLocomotive = sqliteTable(
  'item_locomotive',
  {
    itemId: text()
      .primaryKey()
      .references(() => items.id),
    /** Null = unknown (common on import). */
    dccStatus: text({ enum: DCC_STATUSES }),
    decoderModelId: text().references(() => referenceValues.id),
    decoderInstall: text({ enum: DECODER_INSTALLS }),
    // Addresses only. CVs are never stored: DecoderPro owns them.
    shortAddress: integer(),
    longAddress: integer(),
    consistAddress: integer(),
    lighting: json<string[]>()
      .notNull()
      .$defaultFn(() => []),
    functionLabels: json<Record<string, string>>()
      .notNull()
      .$defaultFn(() => ({})),
    driveNote: text(),
  },
  (t) => [
    ...autoChecks('item_locomotive', t),
    rule('item_locomotive', 'short_address', sql`${t.shortAddress} between 1 and 127`),
    rule('item_locomotive', 'long_address', sql`${t.longAddress} between 1 and 10239`),
    rule('item_locomotive', 'consist_address', sql`${t.consistAddress} between 1 and 127`),
  ],
);

export const itemStructure = sqliteTable(
  'item_structure',
  {
    itemId: text()
      .primaryKey()
      .references(() => items.id),
    buildState: text({ enum: BUILD_STATES }),
    construction: text({ enum: CONSTRUCTIONS }),
    partsComplete: text({ enum: PARTS_COMPLETENESS }),
    footprintWMm: real(),
    footprintDMm: real(),
    lighted: bool(),
  },
  (t) => [...autoChecks('item_structure', t)],
);

export const itemElectronics = sqliteTable(
  'item_electronics',
  {
    itemId: text()
      .primaryKey()
      .references(() => items.id),
    roleId: text().references(() => referenceValues.id),
    firmwareVersion: text(),
    firmwareCheckedOn: text(),
    hardwareRevision: text(),
    warrantyUntilOn: text(),
  },
  (t) => [...autoChecks('item_electronics', t)],
);

/** Status changes and delivery-date slips, one ledger. */
export const itemEvents = sqliteTable(
  'item_events',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    itemId: text()
      .notNull()
      .references(() => items.id),
    kind: text({ enum: ITEM_EVENT_KINDS }).notNull(),
    fromStatus: text({ enum: ITEM_STATUSES }),
    toStatus: text({ enum: ITEM_STATUSES }),
    fromEtaOn: text(),
    toEtaOn: text(),
    etaPrecision: text({ enum: DATE_PRECISIONS }),
    occurredAt: integer().notNull(),
    effectiveOn: text(),
    reason: text(),
    actorUserId: text().references(() => users.id),
  },
  (t) => [
    ...autoChecks('item_events', t),
    rule('item_events', 'status_has_to', sql`${t.kind} <> 'status' or ${t.toStatus} is not null`),
    index('item_events_item_idx').on(t.itemId, t.occurredAt),
  ],
);

export const modifications = sqliteTable(
  'modifications',
  {
    ...standardColumns(),
    itemId: text()
      .notNull()
      .references(() => items.id),
    kind: text({ enum: MODIFICATION_KINDS }).notNull(),
    performedOn: text(),
    performedPrecision: text({ enum: DATE_PRECISIONS }),
    performedBy: text({ enum: PERFORMERS }).notNull().default('self'),
    performedByMemberId: text().references(() => members.id),
    performedByName: text(),
    description: text(),
    /** [{field, before, after}] — core applies these to the item in the same transaction. */
    changes: json<{ field: string; before: unknown; after: unknown }[]>()
      .notNull()
      .$defaultFn(() => []),
    costMinor: integer(),
    costCurrency: text(),
    sourceOrderLineId: text().references((): AnySQLiteColumn => orderLines.id),
    /** Same job applied to many items. */
    groupId: text(),
  },
  (t) => [
    ...autoChecks('modifications', t),
    moneyPair('modifications', t.costMinor, t.costCurrency),
    index('modifications_item_idx').on(t.itemId),
    index('modifications_group_idx').on(t.groupId),
    index('modifications_order_line_idx').on(t.sourceOrderLineId),
  ],
);

// Service log (docs/data-model.md §5, decided 2026-12-21): routine upkeep (cleaning, oiling) with
// due dates. Kept apart from `modifications` so it never counts toward item cost or value (what
// someone else charged counts in Spending only, decided 2026-12-27). When a job is due is worked out
// from the records (core service-log/), never stored.
export const serviceJobs = sqliteTable(
  'service_jobs',
  {
    ...standardColumns(),
    name: text().notNull(),
    nameNorm: text().notNull(),
    /** Whole months between services. */
    intervalMonths: integer().notNull(),
    /** Which items the job covers: owned items of this category (never packs)… */
    category: text({ enum: CATEGORIES }).notNull(),
    /** …and, when set, only those carrying this tag. */
    tagId: text().references(() => referenceValues.id),
    /** Models with this tag are left out, also when they have `tagId`. */
    excludeTagId: text().references(() => referenceValues.id),
    /** Counting starts here for an item with no record yet (YYYY-MM-DD). */
    startsOn: text().notNull(),
    notes: text(),
  },
  (t) => [
    ...autoChecks('service_jobs', t),
    rule('service_jobs', 'interval', sql`${t.intervalMonths} between 1 and 240`),
    index('service_jobs_collection_idx').on(t.collectionId),
  ],
);

/** An item switched off for one job (no reminders for it). */
export const serviceJobSkips = sqliteTable(
  'service_job_skips',
  {
    jobId: text()
      .notNull()
      .references(() => serviceJobs.id),
    itemId: text()
      .notNull()
      .references(() => items.id),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.jobId, t.itemId] }), index('service_job_skips_item_idx').on(t.itemId)],
);

export const serviceRecords = sqliteTable(
  'service_records',
  {
    ...standardColumns(),
    itemId: text()
      .notNull()
      .references(() => items.id),
    /** The job this was done for; null for a one-off with only a label. */
    jobId: text().references(() => serviceJobs.id),
    /** What was done, for a record with no job (and kept when the job is later renamed). */
    label: text().notNull(),
    doneOn: text().notNull(),
    performedBy: text({ enum: PERFORMERS }).notNull().default('self'),
    performedByMemberId: text().references(() => members.id),
    performedByName: text(),
    note: text(),
    /** What someone else charged for it; counts in Spending, never in the item's cost. */
    costMinor: integer(),
    costCurrency: text(),
    /** Records saved in one go; a bill typed for them was split over the group. */
    groupId: text(),
  },
  (t) => [
    ...autoChecks('service_records', t),
    moneyPair('service_records', t.costMinor, t.costCurrency),
    index('service_records_item_idx').on(t.itemId),
    index('service_records_job_idx').on(t.jobId),
    index('service_records_group_idx').on(t.groupId),
  ],
);

/** Lot movement ledger. Current counts are always the sum of this table. */
export const trackMovements = sqliteTable(
  'track_movements',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    itemId: text()
      .notNull()
      .references(() => items.id),
    occurredOn: text().notNull(),
    fromBucket: text({ enum: TRACK_BUCKETS }),
    toBucket: text({ enum: TRACK_BUCKETS }),
    fromFlag: text({ enum: TRACK_FLAGS }).notNull().default('none'),
    toFlag: text({ enum: TRACK_FLAGS }).notNull().default('none'),
    pieces: integer().notNull(),
    reason: text({ enum: MOVEMENT_REASONS }).notNull(),
    orderLineId: text().references((): AnySQLiteColumn => orderLines.id),
    groupId: text(),
    /** Pieces that came in a set: their cost sits on the set, and they're changed through it. */
    fromSet: bool(),
    note: text(),
    createdAt: createdAt(),
    createdBy: text().references(() => users.id),
  },
  (t) => [
    ...autoChecks('track_movements', t),
    rule('track_movements', 'has_bucket', sql`${t.fromBucket} is not null or ${t.toBucket} is not null`),
    rule('track_movements', 'pieces', sql`${t.pieces} > 0`),
    index('track_movements_item_idx').on(t.itemId, t.occurredOn),
    // Undo of an opened pack and deleting/restoring a sale look movements up by these (L2 review E7).
    index('track_movements_group_idx').on(t.groupId),
    index('track_movements_order_line_idx').on(t.orderLineId),
  ],
);

/**
 * A new expected date suggested for a preorder (decided 2026-11-27): Claude checks a maker's
 * schedule through MCP and suggests; the user accepts (the item's date changes, recorded
 * like any edit, so a later date counts as a push-back) or dismisses. One open suggestion
 * per item; a newer one replaces it (kept, marked replaced).
 */
export const etaSuggestions = sqliteTable(
  'eta_suggestions',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    itemId: text()
      .notNull()
      .references((): AnySQLiteColumn => items.id),
    etaOn: text().notNull(),
    etaPrecision: text({ enum: DATE_PRECISIONS }).notNull(),
    sourceUrl: text(),
    note: text(),
    createdAt: createdAt(),
    createdBy: text().references(() => users.id),
    resolvedAt: integer(),
    /** replaced = a newer suggestion took its place before anyone looked (2026-12-09, batch 7). */
    resolution: text({ enum: ['accepted', 'dismissed', 'replaced'] }),
  },
  (t) => [...autoChecks('eta_suggestions', t), index('eta_suggestions_item_idx').on(t.itemId)],
);

/**
 * Track that came in one copy of a set (decided 2026-11-27). Per copy, so changing one copy
 * never changes another. `added_on` is when its pieces went to the Track page lot (null =
 * not yet: the set isn't owned).
 */
export const setTrackLines = sqliteTable(
  'set_track_lines',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    packItemId: text()
      .notNull()
      .references((): AnySQLiteColumn => items.id),
    productId: text()
      .notNull()
      .references(() => products.id),
    pieces: integer().notNull(),
    addedOn: text(),
    createdAt: createdAt(),
  },
  (t) => [
    ...autoChecks('set_track_lines', t),
    rule('set_track_lines', 'pieces', sql`${t.pieces} > 0`),
    index('set_track_lines_pack_idx').on(t.packItemId),
  ],
);
