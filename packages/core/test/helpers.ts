import { type Db, openDatabase, runMigrations } from '@railtally/db';
import { collections, items, users } from '@railtally/db/schema';
import type { RefContext } from '../src/index.ts';

const open: Db[] = [];

export function freshDb(): Db {
  const db = openDatabase(':memory:');
  runMigrations(db, { backupDir: null });
  open.push(db);
  return db;
}

export function closeAll(): void {
  for (const db of open.splice(0)) db.$client.close();
}

/** A migrated database with one user and one collection, and a context acting as them. */
export function setup(): { db: Db; ctx: RefContext; collectionId: string; userId: string } {
  const db = freshDb();
  const user = db.insert(users).values({ displayName: 'Test User' }).returning().get();
  const collection = db
    .insert(collections)
    .values({ name: 'Test Collection', baseCurrency: 'USD', createdBy: user.id })
    .returning()
    .get();
  return {
    db,
    collectionId: collection.id,
    userId: user.id,
    ctx: { collectionId: collection.id, actor: { kind: 'user', userId: user.id } },
  };
}

/** A bare owned item, for tests that only need something to point at reference rows. */
export function addItem(db: Db, collectionId: string, extra: Partial<typeof items.$inferInsert> = {}) {
  return db
    .insert(items)
    .values({ collectionId, category: 'rolling_stock', status: 'owned', statusChangedAt: 0, ...extra })
    .returning()
    .get();
}
