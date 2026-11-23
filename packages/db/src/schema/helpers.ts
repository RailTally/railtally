// Column builders and constraint helpers shared by every table.
// Column names are written camelCase in TypeScript and stored snake_case
// (drizzle `casing: 'snake_case'`), so `deletedAt` becomes `deleted_at`.

import { REFERENCE_ORIGINS } from '@railtally/shared';
import { type SQL, sql } from 'drizzle-orm';
import {
  type AnySQLiteColumn,
  check,
  foreignKey,
  index,
  integer,
  type SQLiteColumn,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { uuidv7 } from 'uuidv7';

/** New primary key. UUIDv7: time-ordered, safe to create offline. */
export const newId = (): string => uuidv7();
export const nowMs = (): number => Date.now();

export const id = () => text().primaryKey().$defaultFn(newId);
export const createdAt = () => integer().notNull().$defaultFn(nowMs);
export const updatedAt = () => integer().notNull().$defaultFn(nowMs).$onUpdateFn(nowMs);
export const bool = () => integer({ mode: 'boolean' }).notNull().default(false);
export const json = <T>() => text({ mode: 'json' }).$type<T>();
export type JsonObject = Record<string, unknown>;

const toSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const quote = (v: string) => `'${v.replaceAll("'", "''")}'`;
const colName = (c: SQLiteColumn) => toSnake(c.name);

/**
 * Generates CHECK constraints from column definitions, so they can't be forgotten:
 *  - text columns declared with `{ enum: [...] }`  -> value must be in the list
 *  - boolean columns                               -> 0 or 1
 *  - JSON columns                                  -> json_valid()
 * Null passes every check (SQL semantics); use .notNull() to forbid it.
 */
export function autoChecks(table: string, cols: Record<string, SQLiteColumn>) {
  const out = [];
  for (const c of Object.values(cols)) {
    const name = `${table}_${colName(c)}_check`;
    if (c.columnType === 'SQLiteBoolean') {
      out.push(check(name, sql`${c} in (0, 1)`));
    } else if (c.columnType === 'SQLiteTextJson') {
      out.push(check(name, sql`json_valid(${c})`));
    } else if (c.enumValues && c.enumValues.length > 0) {
      out.push(check(name, sql`${c} in (${sql.raw(c.enumValues.map(quote).join(', '))})`));
    }
  }
  return out;
}

/** A named CHECK for anything autoChecks can't infer. */
export const rule = (table: string, name: string, condition: SQL) => check(`${table}_${name}_check`, condition);

/** An amount and its currency must be set together. */
export const moneyPair = (table: string, amount: SQLiteColumn, currency: SQLiteColumn) =>
  rule(table, `${colName(amount)}_currency`, sql`(${amount} is null) = (${currency} is null)`);

// ---------------------------------------------------------------------------
// Reference-list columns (docs/data-model.md §1.2), spread into each list table.

export const referenceColumns = () => ({
  globalKey: text(),
  name: text().notNull(),
  nameNorm: text().notNull(),
  aliases: json<string[]>()
    .notNull()
    .$defaultFn(() => []),
  hidden: bool(),
  origin: text({ enum: REFERENCE_ORIGINS }).notNull().default('user'),
  userModified: bool(),
  mergedIntoId: text(),
  scaleIds: json<string[]>(),
  sortOrder: integer(),
  notes: text(),
});

interface ReferenceTableCols {
  id: AnySQLiteColumn;
  collectionId: AnySQLiteColumn;
  globalKey: AnySQLiteColumn;
  nameNorm: AnySQLiteColumn;
  mergedIntoId: AnySQLiteColumn;
  deletedAt: AnySQLiteColumn;
}

/**
 * Indexes + self-FK every reference table needs.
 * `scope` = the columns a name must be unique within (default: the collection).
 */
export function referenceExtras(table: string, t: ReferenceTableCols, scope: AnySQLiteColumn[] = [t.collectionId]) {
  return [
    uniqueIndex(`${table}_global_key_uq`).on(t.collectionId, t.globalKey).where(sql`${t.globalKey} is not null`),
    uniqueIndex(`${table}_name_uq`)
      .on(...(scope as [AnySQLiteColumn, ...AnySQLiteColumn[]]), t.nameNorm)
      .where(sql`${t.deletedAt} is null and ${t.mergedIntoId} is null`),
    index(`${table}_merged_into_idx`).on(t.mergedIntoId),
    foreignKey({ name: `${table}_merged_into_fk`, columns: [t.mergedIntoId], foreignColumns: [t.id] }),
  ];
}
