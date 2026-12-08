export { type Db, openDatabase } from './client.ts';
export {
  backupDatabase,
  MIGRATIONS_DIR,
  type MigrationResult,
  NewerDatabaseError,
  pendingMigrations,
  prunePreMigrationBackups,
  runMigrations,
} from './migrate.ts';
export { newId } from './schema/helpers.ts';
export * as schema from './schema/index.ts';
