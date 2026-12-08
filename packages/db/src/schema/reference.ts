// §3 Reference lists

import {
  LOCATION_KINDS,
  REFERENCE_LIST_KEYS,
  RETAILER_KINDS,
  ROAD_NAME_KINDS,
  SUCCESSION_KINDS,
  TRACK_GAUGE_KINDS,
} from '@railtally/shared';
import { sql } from 'drizzle-orm';
import { type AnySQLiteColumn, index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { collections, standardColumns } from './accounts.ts';
import {
  autoChecks,
  bool,
  createdAt,
  id,
  type JsonObject,
  json,
  referenceColumns,
  referenceExtras,
  rule,
} from './helpers.ts';

export const scales = sqliteTable(
  'scales',
  {
    ...standardColumns(),
    ...referenceColumns(),
    /** Ratio denominator: 160, 150, 148, 87… */
    ratio: integer().notNull(),
    gaugeMm: real().notNull(),
    trackGaugeKind: text({ enum: TRACK_GAUGE_KINDS }).notNull().default('standard'),
    regionNote: text(),
  },
  (t) => [...autoChecks('scales', t), ...referenceExtras('scales', t), rule('scales', 'ratio', sql`${t.ratio} > 0`)],
);

export const manufacturers = sqliteTable(
  'manufacturers',
  {
    ...standardColumns(),
    ...referenceColumns(),
    website: text(),
    country: text(),
    activeFromYear: integer(),
    activeToYear: integer(),
    catalogNumberHint: text(),
    /** Categories they make; null/empty = every category. */
    categories: json<string[]>(),
  },
  (t) => [...autoChecks('manufacturers', t), ...referenceExtras('manufacturers', t)],
);

export const productLines = sqliteTable(
  'product_lines',
  {
    ...standardColumns(),
    ...referenceColumns(),
    manufacturerId: text()
      .notNull()
      .references(() => manufacturers.id),
  },
  (t) => [...autoChecks('product_lines', t), ...referenceExtras('product_lines', t, [t.manufacturerId])],
);

export const roadNames = sqliteTable(
  'road_names',
  {
    ...standardColumns(),
    ...referenceColumns(),
    reportingMark: text(),
    kind: text({ enum: ROAD_NAME_KINDS }).notNull(),
    isFictional: bool(),
    /** Nothing with 0 ever leaves the install. Core defaults it to 0 for fictional roads. */
    shareWithCommunity: integer({ mode: 'boolean' }).notNull().default(true),
    country: text(),
    activeFromYear: integer(),
    activeToYear: integer(),
  },
  (t) => [
    ...autoChecks('road_names', t),
    ...referenceExtras('road_names', t),
    index('road_names_mark_idx').on(t.collectionId, t.reportingMark),
  ],
);

export const roadNameSuccessions = sqliteTable(
  'road_name_successions',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    predecessorId: text()
      .notNull()
      .references(() => roadNames.id),
    successorId: text()
      .notNull()
      .references(() => roadNames.id),
    year: integer(),
    kind: text({ enum: SUCCESSION_KINDS }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...autoChecks('road_name_successions', t),
    uniqueIndex('road_name_successions_uq').on(t.predecessorId, t.successorId),
    index('road_name_successions_successor_idx').on(t.successorId),
    rule('road_name_successions', 'not_self', sql`${t.predecessorId} <> ${t.successorId}`),
  ],
);

/** Anyone you buy from or sell to. */
export const retailers = sqliteTable(
  'retailers',
  {
    ...standardColumns(),
    ...referenceColumns(),
    kind: text({ enum: RETAILER_KINDS }).notNull(),
    website: text(),
    defaultCurrency: text(),
    /** Basis points: 500 = 5%. */
    defaultDepositBp: integer(),
    defaultFeeBp: integer(),
  },
  (t) => [
    ...autoChecks('retailers', t),
    ...referenceExtras('retailers', t),
    rule(
      'retailers',
      'bp_range',
      sql`coalesce(${t.defaultDepositBp}, 0) between 0 and 10000 and coalesce(${t.defaultFeeBp}, 0) between 0 and 10000`,
    ),
  ],
);

export const locations = sqliteTable(
  'locations',
  {
    ...standardColumns(),
    ...referenceColumns(),
    parentId: text().references((): AnySQLiteColumn => locations.id),
    kind: text({ enum: LOCATION_KINDS }).notNull(),
    isPhysical: integer({ mode: 'boolean' }).notNull().default(true),
  },
  (t) => [
    ...autoChecks('locations', t),
    // Names only need to be unique among siblings ("Box 1" can exist on every shelf).
    ...referenceExtras('locations', t, [t.collectionId, t.parentId]),
    // The index above treats every NULL parent as different, so top-level names need their own
    // (Codex review #44).
    uniqueIndex('locations_root_name_uq')
      .on(t.collectionId, t.nameNorm)
      .where(sql`${t.parentId} is null and ${t.deletedAt} is null and ${t.mergedIntoId} is null`),
    index('locations_parent_idx').on(t.parentId),
  ],
);

/** Every simple list in one table; `list_key` says which list. */
export const referenceValues = sqliteTable(
  'reference_values',
  {
    ...standardColumns(),
    ...referenceColumns(),
    listKey: text({ enum: REFERENCE_LIST_KEYS }).notNull(),
    code: text(),
    manufacturerId: text().references(() => manufacturers.id),
    parentId: text().references((): AnySQLiteColumn => referenceValues.id),
    attributes: json<JsonObject>()
      .notNull()
      .$defaultFn(() => ({})),
  },
  (t) => [
    ...autoChecks('reference_values', t),
    ...referenceExtras('reference_values', t, [t.collectionId, t.listKey]),
    index('reference_values_list_idx').on(t.collectionId, t.listKey),
  ],
);
