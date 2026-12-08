import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema/index.ts';

/**
 * Opens (or creates) a RailTally database with the settings every connection needs.
 * `path` may be ':memory:' for tests.
 *
 * Keep database files on local disk. SQLite locking over NFS/SMB or inside
 * Dropbox/OneDrive folders is unreliable and can corrupt the file.
 */
export function openDatabase(path: string) {
  const sqlite = new Database(path);
  try {
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('busy_timeout = 5000');
    sqlite.pragma('synchronous = NORMAL');
  } catch (err) {
    // Not a database (damaged, or something else): let go of the file, or Windows keeps it
    // locked and a restore can't put the previous database back.
    sqlite.close();
    throw err;
  }
  // Must match `casing` in drizzle.config.ts.
  return drizzle({ client: sqlite, schema, casing: 'snake_case' });
}

export type Db = ReturnType<typeof openDatabase>;
