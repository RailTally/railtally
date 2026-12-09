// Validation shapes (roadmap 1.2). Every JSON column and every API/import input is checked
// against one of these before it reaches the database, so the server, importer, MCP and
// web app all accept and reject exactly the same data.
//
// The database CHECK constraints are the last line of defence; these give friendly,
// field-level errors first.

import { type CATEGORIES, DATE_PRECISIONS, REFERENCE_LIST_KEYS, type ReferenceListKey } from '@railtally/shared';
import { z } from 'zod';
import { CoreError } from './errors.ts';
import { msg } from './messages.ts';
import { cleanText } from './normalize.ts';

// --- Primitives -------------------------------------------------------------------

/** Optional text: trimmed, whitespace collapsed; blank becomes undefined (i.e. not set). */
export const text = (max = 200) =>
  z.preprocess(
    (v) => (typeof v === 'string' || typeof v === 'number' ? (cleanText(v) ?? undefined) : v),
    z.string().max(max).optional(),
  );

export const requiredText = (max = 200) =>
  z.preprocess(
    (v) => (typeof v === 'string' || typeof v === 'number' ? (cleanText(v) ?? '') : v),
    z.string().min(1, 'required').max(max),
  );

/**
 * ISO 4217 currency codes this runtime knows. `Intl.NumberFormat` formats ANY
 * well-formed code (even "XYZ"), so membership in the official list is the real test.
 */
const KNOWN_CURRENCIES = new Set(Intl.supportedValuesOf('currency'));

/** ISO 4217 currency code, e.g. USD, JPY. */
export const currencyCode = z
  .string()
  .regex(/^[A-Z]{3}$/, 'use a 3-letter currency code like USD')
  .refine((c) => KNOWN_CURRENCIES.has(c), 'unknown currency code');

/** Money in minor units (cents, yen…). Integers only, never floats. */
export const moneyMinor = z.number().int('money is stored in whole minor units').safe();

/** A real calendar date as YYYY-MM-DD. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'not a real date');

export const datePrecision = z.enum(DATE_PRECISIONS);

/** A fuzzy date: "March 2026" is { on: '2026-03-01', precision: 'month' }. */
export const fuzzyDate = z
  .object({ on: isoDate, precision: datePrecision })
  .refine(
    ({ on, precision }) =>
      precision === 'day' ||
      (precision === 'month' && on.endsWith('-01')) ||
      (precision === 'quarter' && /-(01|04|07|10)-01$/.test(on)) ||
      (precision === 'year' && on.endsWith('-01-01')),
    'a month/quarter/year date must be stored as its first day',
  );

/** Stable slug for seeded/community rows: `mfr:kato`, `road:bnsf`, `car_type:boxcar`. */
export const globalKey = z
  .string()
  .regex(/^[a-z][a-z0-9_]*:[a-z0-9][a-z0-9-]*$/, 'global keys look like mfr:kato or road:bnsf');

/** Other spellings for a reference entry. Cleaned, de-duplicated, empty ones dropped. */
export const aliases = z
  .array(z.string())
  .max(50)
  .transform((list) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of list) {
      const a = cleanText(raw);
      if (a && a.length <= 100 && !seen.has(a.toLowerCase())) {
        seen.add(a.toLowerCase());
        out.push(a);
      }
    }
    return out;
  });

export const isoCountry = z.string().regex(/^[A-Z]{2}$/, 'use a 2-letter country code like US');

export const year = z.number().int().min(1800).max(2200);

// --- Reference list attributes (reference_values.attributes) -------------------------

const optionalBool = z.boolean().optional();

/** The shape of `attributes` for each simple reference list. Unknown keys are rejected. */
export const REFERENCE_ATTRIBUTES = {
  car_type: z.strictObject({
    aar_code: z
      .string()
      .regex(/^[A-Z]{1,4}$/)
      .optional(),
    jmri_type: text(60).optional(),
  }),
  prototype_model: z.strictObject({
    builder: text(80).optional(),
    wheel_arrangement: text(20).optional(),
    first_built: year.optional(),
    /** Where it ran (ISO 3166-1 alpha-2, e.g. "US"); drives the "My regions" filter. */
    country: z
      .string()
      .regex(/^[A-Z]{2}$/, 'two-letter country code')
      .optional(),
  }),
  coupler_type: z.strictObject({ mount: z.enum(['body', 'truck', 'either']).optional() }),
  wheel_type: z.strictObject({ material: z.enum(['metal', 'plastic']).optional(), low_profile: optionalBool }),
  axle_length: z.strictObject({ inches: z.number().positive().max(5).optional() }),
  decoder_model: z.strictObject({
    sound: optionalBool,
    format: z.enum(['next18', 'next18s', 'drop_in', 'wired', 'plux', '21mtc', '8pin', '6pin', 'other']).optional(),
  }),
  track_system: z.strictObject({ rail_code: z.number().int().positive().max(500).optional() }),
  paint_scheme: z.strictObject({ road_name_global_key: globalKey.optional() }),
  packaging_type: z.strictObject({}),
  electronics_role: z.strictObject({}),
  expense_category: z.strictObject({ tracks_as_parts: optionalBool }),
  tag: z.strictObject({
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
  }),
} satisfies Record<ReferenceListKey, z.ZodType>;

export function referenceAttributes(listKey: ReferenceListKey) {
  return REFERENCE_ATTRIBUTES[listKey];
}

// --- Product attributes (products.attributes), by category ----------------------------

export const PRODUCT_ATTRIBUTES = {
  locomotive: z.strictObject({
    factory_dcc: z.enum(['dc_only', 'dcc_ready', 'dcc_installed', 'dcc_sound']).optional(),
    factory_decoder: text(80).optional(),
  }),
  rolling_stock: z.strictObject({
    length_scale_ft: z.number().positive().max(200).optional(),
  }),
  structure: z.strictObject({
    footprint_w_mm: z.number().positive().optional(),
    footprint_d_mm: z.number().positive().optional(),
  }),
  track: z.strictObject({
    piece_type: z.enum(['straight', 'curve', 'turnout', 'crossing', 'bumper', 'feeder', 'joiner', 'other']).optional(),
    length_mm: z.number().positive().max(5000).optional(),
    radius_mm: z.number().positive().max(10000).optional(),
    angle_deg: z.number().positive().max(360).optional(),
    turnout_number: z.number().positive().max(20).optional(),
  }),
  electronics: z.strictObject({
    model_number: text(80).optional(),
  }),
  scenery: z.strictObject({}),
  vehicle: z.strictObject({}),
  figure: z.strictObject({}),
  accessory: z.strictObject({}),
} satisfies Record<(typeof CATEGORIES)[number], z.ZodType>;

/** Free-form extra fields on an item: flat JSON values only, bounded in size. */
export const customFields = z
  .record(z.string().max(60), z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]))
  .refine((r) => Object.keys(r).length <= 100, 'at most 100 custom fields');

// --- Running a schema -------------------------------------------------------------------

/** Parses or throws a CoreError('validation_failed') carrying per-field messages. */
/** A reporting mark (BNSF, GATX, PBRX): 1-6 letters (and &), stored in capitals. */
export const reportingMark = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z&]{0,5}$/, 'reporting marks are 1-6 letters');

export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new CoreError('validation_failed', msg('validation.someFieldsValid'), {
      fields: z.flattenError(result.error).fieldErrors,
      form: z.flattenError(result.error).formErrors,
    });
  }
  return result.data;
}

export const LIST_KEYS = REFERENCE_LIST_KEYS;
