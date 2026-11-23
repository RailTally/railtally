import { openDatabase, runMigrations, schema, type Db } from '../src/index.ts';

export function freshDb(): Db {
  const db = openDatabase(':memory:');
  runMigrations(db, { backupDir: null });
  return db;
}

/** A user + collection to hang test rows on. */
export function seedCollection(db: Db) {
  const user = db.insert(schema.users).values({ displayName: 'Test User' }).returning().get();
  const collection = db
    .insert(schema.collections)
    .values({ name: 'Test Collection', baseCurrency: 'USD', createdBy: user.id })
    .returning()
    .get();
  return { user, collection };
}

/** Run a statement and return the SQLite error message, or null if it succeeded. */
export function sqliteError(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
