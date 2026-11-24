// Finds every column in the schema that points at a given table, straight from the
// Drizzle definitions. Merging and usage counts rely on this, so a table added later is
// covered automatically instead of needing a hand-maintained list.

import * as schema from '@railtally/db/schema';
import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';

export interface ReferencingColumn {
  /** SQL table name, e.g. `items`. */
  table: string;
  /** SQL column name, e.g. `current_road_name_id`. */
  column: string;
  /** True for a table's own `merged_into_id` self-reference. */
  isMergePointer: boolean;
}

const ALL_TABLES: SQLiteTable[] = (Object.values(schema) as unknown[]).filter((v): v is SQLiteTable =>
  is(v, SQLiteTable),
);

/** Drizzle keeps camelCase keys; the database uses snake_case (`casing: 'snake_case'`). */
export const toSnake = (key: string): string => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

const cache = new Map<SQLiteTable, ReferencingColumn[]>();

export function referencingColumns(target: SQLiteTable): ReferencingColumn[] {
  const hit = cache.get(target);
  if (hit) return hit;
  const found: ReferencingColumn[] = [];
  for (const table of ALL_TABLES) {
    const config = getTableConfig(table);
    for (const fk of config.foreignKeys) {
      const ref = fk.reference();
      const foreign = ref.foreignColumns[0];
      const local = ref.columns[0];
      if (!foreign || !local || ref.columns.length !== 1) continue;
      if (foreign.table !== target || toSnake(foreign.name) !== 'id') continue;
      const column = toSnake(local.name);
      found.push({ table: config.name, column, isMergePointer: table === target && column === 'merged_into_id' });
    }
  }
  cache.set(target, found);
  return found;
}

/** Reference tables that carry a `scale_ids` JSON array. */
export const TABLES_WITH_SCALE_IDS: string[] = ALL_TABLES.filter((t) =>
  getTableConfig(t).columns.some((c) => toSnake(c.name) === 'scale_ids'),
).map((t) => getTableConfig(t).name);

export const sqlTableName = (table: SQLiteTable): string => getTableConfig(table).name;
