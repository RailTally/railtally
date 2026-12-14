// Every reference list RailTally has, and what is special about each.
// Dedicated tables (scales, manufacturers, …) plus one "kind" per simple list stored in
// reference_values (car types, couplers, tags, …).

import {
  locations,
  manufacturers,
  productLines,
  referenceValues,
  retailers,
  roadNames,
  scales,
  series,
} from '@railtally/db/schema';
import {
  CATEGORIES,
  LOCATION_KINDS,
  REFERENCE_LIST_KEYS,
  RETAILER_KINDS,
  type ReferenceListKey,
  ROAD_NAME_KINDS,
  TRACK_GAUGE_KINDS,
} from '@railtally/shared';
import { z } from 'zod';
import { currencyCode, isoCountry, REFERENCE_ATTRIBUTES, text, year } from '../validation.ts';

export const TABLE_KINDS = [
  'scale',
  'manufacturer',
  'product_line',
  'road_name',
  'retailer',
  'location',
  'series',
] as const;
export type TableKind = (typeof TABLE_KINDS)[number];
export type ReferenceKind = TableKind | ReferenceListKey;
export const REFERENCE_KINDS: readonly ReferenceKind[] = [...TABLE_KINDS, ...REFERENCE_LIST_KEYS];

export type ReferenceTable =
  | typeof scales
  | typeof manufacturers
  | typeof productLines
  | typeof roadNames
  | typeof retailers
  | typeof locations
  | typeof series
  | typeof referenceValues;

/**
 * The columns every reference table shares (docs/data-model.md §1.2). Used to read and
 * filter any reference table the same way; each table's extra columns are handled by
 * its `fields` schema.
 */
export type CommonTable = typeof manufacturers;

/** Where a name has to be unique, beyond "in this collection". */
export type UniqueScope = 'collection' | 'manufacturer' | 'parent';

export interface KindDef {
  kind: ReferenceKind;
  table: ReferenceTable;
  /** reference_values rows: which list. */
  listKey?: ReferenceListKey;
  uniqueScope: UniqueScope;
  /** Prefix for seed global keys, e.g. `mfr` -> `mfr:kato`. */
  keyPrefix: string;
  /** Kind-specific fields (beyond name/aliases/hidden/notes/sortOrder/scaleIds). */
  fields: z.ZodObject;
  /** Fields that must be present on create. */
  requiredOnCreate: string[];
  /** For fields pointing at other reference rows: which kind they point at. */
  links: Record<string, ReferenceKind>;
}

const bp = z.number().int().min(0).max(10_000);

const TABLE_DEFS: Record<TableKind, Omit<KindDef, 'kind'>> = {
  scale: {
    table: scales,
    uniqueScope: 'collection',
    keyPrefix: 'scale',
    fields: z.strictObject({
      ratio: z.number().int().positive().max(1000),
      gaugeMm: z.number().positive().max(2000),
      trackGaugeKind: z.enum(TRACK_GAUGE_KINDS),
      regionNote: text(120),
    }),
    requiredOnCreate: ['ratio', 'gaugeMm'],
    links: {},
  },
  manufacturer: {
    table: manufacturers,
    uniqueScope: 'collection',
    keyPrefix: 'mfr',
    fields: z.strictObject({
      website: z.url().max(300).nullable(),
      country: isoCountry.nullable(),
      activeFromYear: year.nullable(),
      activeToYear: year.nullable(),
      catalogNumberHint: text(120),
      /** Categories they make; null/empty = every category. */
      categories: z.array(z.enum(CATEGORIES)).max(CATEGORIES.length).nullable(),
    }),
    requiredOnCreate: [],
    links: {},
  },
  product_line: {
    table: productLines,
    uniqueScope: 'manufacturer',
    keyPrefix: 'line',
    fields: z.strictObject({ manufacturerId: z.string().min(1) }),
    requiredOnCreate: ['manufacturerId'],
    links: { manufacturerId: 'manufacturer' },
  },
  road_name: {
    table: roadNames,
    uniqueScope: 'collection',
    keyPrefix: 'road',
    fields: z.strictObject({
      reportingMark: z
        .string()
        .regex(/^[A-Z][A-Z&]{0,5}$/, 'reporting marks are 1-6 capital letters')
        .nullable(),
      kind: z.enum(ROAD_NAME_KINDS),
      isFictional: z.boolean(),
      shareWithCommunity: z.boolean(),
      country: isoCountry.nullable(),
      activeFromYear: year.nullable(),
      activeToYear: year.nullable(),
    }),
    requiredOnCreate: ['kind'],
    links: {},
  },
  retailer: {
    table: retailers,
    uniqueScope: 'collection',
    keyPrefix: 'retailer',
    fields: z.strictObject({
      kind: z.enum(RETAILER_KINDS),
      website: z.url().max(300).nullable(),
      defaultCurrency: currencyCode.nullable(),
      defaultDepositBp: bp.nullable(),
      defaultFeeBp: bp.nullable(),
    }),
    requiredOnCreate: ['kind'],
    links: {},
  },
  location: {
    table: locations,
    uniqueScope: 'parent',
    keyPrefix: 'loc',
    fields: z.strictObject({
      parentId: z.string().min(1).nullable(),
      kind: z.enum(LOCATION_KINDS),
      isPhysical: z.boolean(),
    }),
    requiredOnCreate: ['kind'],
    links: { parentId: 'location' },
  },
  // A maker's series (state cars); its entries and links live in series_entries /
  // series_entry_products, handled by core series/ (data-model §4 `series`).
  series: {
    table: series,
    uniqueScope: 'collection',
    keyPrefix: 'series',
    fields: z.strictObject({
      manufacturerId: z.string().min(1).nullable(),
      description: text(2000).nullable(),
    }),
    requiredOnCreate: [],
    links: { manufacturerId: 'manufacturer' },
  },
};

function listDef(listKey: ReferenceListKey): Omit<KindDef, 'kind'> {
  return {
    table: referenceValues,
    listKey,
    uniqueScope: 'collection',
    keyPrefix: listKey,
    fields: z.strictObject({
      code: text(40),
      manufacturerId: z.string().min(1).nullable(),
      parentId: z.string().min(1).nullable(),
      attributes: REFERENCE_ATTRIBUTES[listKey],
    }),
    requiredOnCreate: [],
    links: { manufacturerId: 'manufacturer', parentId: listKey },
  };
}

export function isReferenceKind(value: string): value is ReferenceKind {
  return (REFERENCE_KINDS as readonly string[]).includes(value);
}

export function kindDef(kind: ReferenceKind): KindDef {
  const base = (TABLE_KINDS as readonly string[]).includes(kind)
    ? TABLE_DEFS[kind as TableKind]
    : listDef(kind as ReferenceListKey);
  return { kind, ...base };
}
