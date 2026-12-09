// Deletes a collection and every row that belongs to it (decided 2026-11-29, for expired demo
// sandboxes). Not offered in the app: a real collection is never deleted wholesale.
//
// Tables are found from the schema, so a table added later is included without changes here:
//  - every table with a `collection_id` column loses that collection's rows;
//  - tables without one (item details, item tags, import batch rows) lose the rows that point
//    at the collection's rows;
//  - the search index loses the collection's entries.
// Foreign keys are checked at the end (deferred), so the order doesn't matter, and a row left
// pointing at a deleted one makes the whole delete fail and roll back.
//
// Account tables (users, sessions, sign-in methods, preferences) are left alone: the caller
// decides what happens to the people. Returns the photo files no collection uses any more, for
// the server to remove from disk.

import type { Db } from '@railtally/db';
import * as schema from '@railtally/db/schema';
import { getTableName, is, sql } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';

const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Tables that hold people, not collection data, plus the collections table itself. */
const SKIP = new Set(['users', 'sessions', 'user_identities', 'user_preferences', 'collections', 'exchange_rates']);
const SEARCH_TABLES = ['search_index', 'search_codes', 'search_pending'];

interface TableInfo {
  name: string;
  scoped: boolean;
  /** Foreign keys: own column → referenced table. */
  fks: { column: string; table: string }[];
}

function tables(): TableInfo[] {
  const out: TableInfo[] = [];
  for (const t of Object.values(schema)) {
    if (!is(t, SQLiteTable)) continue;
    const config = getTableConfig(t);
    out.push({
      name: config.name,
      scoped: config.columns.some((c) => snake(c.name) === 'collection_id'),
      fks: config.foreignKeys.flatMap((fk) => {
        const ref = fk.reference();
        const column = ref.columns[0];
        return column ? [{ column: snake(column.name), table: getTableName(ref.foreignTable) }] : [];
      }),
    });
  }
  return out;
}

export function deleteCollectionData(db: Db, collectionId: string): { filesToRemove: string[] } {
  const all = tables();
  const scoped = new Set(all.filter((t) => t.scoped).map((t) => t.name));
  const run = (query: string, ...params: unknown[]) => db.$client.prepare(query).run(...params);

  return db.transaction(() => {
    run('PRAGMA defer_foreign_keys = ON');
    const shas = (
      db.$client.prepare('SELECT DISTINCT sha256 FROM attachments WHERE collection_id = ?').all(collectionId) as {
        sha256: string;
      }[]
    ).map((r) => r.sha256);

    // Rows without a collection_id of their own, through the scoped rows they point at.
    for (const t of all) {
      if (t.scoped || SKIP.has(t.name)) continue;
      for (const fk of t.fks) {
        if (!scoped.has(fk.table)) continue;
        run(
          `DELETE FROM ${quote(t.name)} WHERE ${quote(fk.column)} IN (SELECT id FROM ${quote(fk.table)} WHERE collection_id = ?)`,
          collectionId,
        );
      }
    }
    for (const name of SEARCH_TABLES) run(`DELETE FROM ${quote(name)} WHERE collection_id = ?`, collectionId);
    for (const name of scoped) run(`DELETE FROM ${quote(name)} WHERE collection_id = ?`, collectionId);
    run('DELETE FROM collections WHERE id = ?', collectionId);

    const stillUsed = db.$client.prepare('SELECT 1 FROM attachments WHERE sha256 = ? LIMIT 1');
    return { filesToRemove: shas.filter((sha) => !stillUsed.get(sha)) };
  });
}

/** For tests: rows still carrying this collection id anywhere. */
export function countCollectionRows(db: Db, collectionId: string): number {
  let total = 0;
  for (const t of tables()) {
    if (!t.scoped) continue;
    const row = db.$client
      .prepare(`SELECT count(*) AS n FROM ${quote(t.name)} WHERE collection_id = ?`)
      .get(collectionId) as { n: number };
    total += row.n;
  }
  return total + (db.get<{ n: number }>(sql`SELECT count(*) AS n FROM collections WHERE id = ${collectionId}`)?.n ?? 0);
}
