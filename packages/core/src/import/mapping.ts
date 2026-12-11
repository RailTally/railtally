// What an import mapping says (roadmap 1.27): which rows and columns of a sheet hold the
// table, what each column means, and how to translate its values. Stored in
// import_mappings.config so the same workbook maps itself next time.

import { CATEGORIES, ENUM_VALUES, IMPORT_FIELD_KEYS } from '@railtally/shared';
import { z } from 'zod';
import { text } from '../validation.ts';

const column = z.string().regex(/^[A-Z]{1,3}$/, 'a column letter like A or AF');

export const ImportMapping = z
  .strictObject({
    /**
     * create: every row becomes a new item (the first import). update (decided 2026-11-27):
     * rows are matched to existing items by their RailTally ID column and only changed cells
     * are written; nothing is created. See update.ts.
     */
    mode: z.enum(['create', 'update']).default('create'),
    headerRow: z.number().int().min(1).max(10_000),
    firstColumn: column,
    lastColumn: column,
    /** Optional last data row (inclusive); otherwise every row below the header. */
    lastRow: z.number().int().min(1).max(10_000).optional(),
    /**
     * Sheet rows (1-based) unticked in the preview: left out as if they weren't there
     * (2026-12-11). Only for this file, so never kept in a saved mapping; create mode only.
     */
    skipRows: z.array(z.number().int().min(1).max(1_048_576)).max(10_000).optional(),
    defaults: z.strictObject({
      category: z.enum(CATEGORIES),
      status: z.enum(ENUM_VALUES.status),
      /** Scale for rows without a Scale column (most sheets: everything is one scale). */
      scaleId: z.string().min(1).max(100).nullable().optional(),
    }),
    columns: z.record(
      column,
      z.strictObject({
        field: z.enum(IMPORT_FIELD_KEYS),
        /**
         * Raw cell text → what it means. For enums: the enum value. For references: an
         * existing entry id, "new" to add it, or null to leave the field empty.
         */
        values: z.record(z.string().max(200), z.string().max(100).nullable()).optional(),
      }),
    ),
    /**
     * How text dates are read: month/day/year or day/month/year. The web app sends what the
     * collection setting (or, for "auto", the browser) says; without it the collection setting
     * decides, and month/day/year when that is "auto" (API and MCP callers).
     */
    dateOrder: z.enum(['mdy', 'dmy']).optional(),
    /** "Master 40004747" → product line "Master", catalog number "40004747". Default on. */
    splitProductLine: z.boolean().default(true),
    /** Name a mapping to reuse it for the same layout next time. */
    saveAs: text(80).nullable().optional(),
  })
  .superRefine((m, ctx) => {
    if (m.mode === 'update' && m.skipRows?.length) {
      ctx.addIssue({ code: 'custom', path: ['skipRows'], message: 'only for importing new items' });
    }
    // A list column's values must name one of its choices (or null: the default), or the import
    // would fail at the database's CHECK instead of saying what's wrong.
    for (const [col, spec] of Object.entries(m.columns)) {
      if (!(spec.field in ENUM_VALUES) || !spec.values) continue;
      const allowed = ENUM_VALUES[spec.field as keyof typeof ENUM_VALUES] as readonly string[];
      for (const [raw, v] of Object.entries(spec.values)) {
        if (v !== null && !allowed.includes(v)) {
          ctx.addIssue({
            code: 'custom',
            path: ['columns', col, 'values', raw],
            message: `must be one of ${allowed.join(', ')}`,
          });
        }
      }
    }
  });

/**
 * A column's value map as an object with only its own keys, so a cell reading "toString" or
 * "constructor" never finds something inherited (Antigravity review 2026-12-10).
 */
export function ownValues(
  values: Record<string, string | null> | undefined,
): Record<string, string | null> | undefined {
  return values ? Object.assign(Object.create(null) as Record<string, string | null>, values) : undefined;
}

export type ImportMappingInput = z.input<typeof ImportMapping>;
export type ImportMappingConfig = z.output<typeof ImportMapping>;

export {
  type CellValue,
  ENUM_VALUES,
  headerFingerprint,
  IMPORT_FIELDS,
  type ImportField,
  suggestField,
} from '@railtally/shared';
