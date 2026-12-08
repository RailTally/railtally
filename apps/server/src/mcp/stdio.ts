// MCP over stdio, for local installs: `node apps/server/src/main.ts --stdio` (roadmap 2.13).
//
// Opens the same database as the server, read-only in practice: the connection is set to
// `query_only`, so SQLite itself refuses any write. It never migrates or seeds; if the
// database is missing or behind, it says to start the server once and exits.
//
// Collection: the only one there is, or `--collection <id>` / RAILTALLY_MCP_COLLECTION.
// stdout carries the MCP protocol, so every message for people goes to stderr.

import { existsSync } from 'node:fs';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { type Db, NewerDatabaseError, openDatabase, pendingMigrations, schema } from '@railtally/db';
import { isNull } from 'drizzle-orm';
import { ConfigError, loadConfig } from '../config.ts';
import { createMcpServer } from './tools.ts';

/** The collection id asked for on the command line or in the environment, if any. */
export function requestedCollection(argv: string[], env: NodeJS.ProcessEnv = process.env): string | null {
  const i = argv.indexOf('--collection');
  if (i >= 0) {
    const id = argv[i + 1];
    if (!id || id.startsWith('--')) throw new ConfigError('--collection needs a collection id after it.');
    return id;
  }
  return env.RAILTALLY_MCP_COLLECTION?.trim() || null;
}

/** Picks the collection to serve, or explains (as a ConfigError) why it can't. */
export function pickCollection(db: Db, requested: string | null): { id: string; name: string } {
  const live = db
    .select({ id: schema.collections.id, name: schema.collections.name })
    .from(schema.collections)
    .where(isNull(schema.collections.deletedAt))
    .all();
  const listing = live.map((c) => `  ${c.id}  ${c.name}`).join('\n');
  if (requested) {
    const found = live.find((c) => c.id === requested);
    if (!found) throw new ConfigError(`No collection with id ${requested}. Collections:\n${listing || '  (none)'}`);
    return found;
  }
  if (live.length === 1 && live[0]) return live[0];
  if (live.length === 0) throw new ConfigError('This RailTally has no collection yet. Finish first-run setup first.');
  throw new ConfigError(
    `This RailTally has ${live.length} collections; pick one with --collection <id> or RAILTALLY_MCP_COLLECTION:\n${listing}`,
  );
}

/** Opens the server's database for MCP reads only. */
export function openForMcp(dbPath: string): Db {
  if (!existsSync(dbPath)) {
    throw new ConfigError(`No database at ${dbPath}. Start the RailTally server once (or check RAILTALLY_DATA_DIR).`);
  }
  const db = openDatabase(dbPath);
  const pending = pendingMigrations(db);
  if (pending !== 0) {
    db.$client.close();
    throw new ConfigError(
      pending < 0
        ? new NewerDatabaseError().message
        : 'The database needs upgrading. Start the RailTally server once, then try again.',
    );
  }
  db.$client.pragma('query_only = ON');
  return db;
}

export async function runStdio(argv: string[], version: string): Promise<void> {
  try {
    const config = loadConfig();
    const db = openForMcp(config.dbPath);
    const collection = pickCollection(db, requestedCollection(argv));
    const server = createMcpServer({ db, collectionId: collection.id, version });
    await server.connect(new StdioServerTransport());
    console.error(`RailTally ${version} MCP (read-only) on stdio, collection "${collection.name}"`);
    const close = () => {
      void server.close().finally(() => {
        db.$client.close();
        process.exit(0);
      });
    };
    process.stdin.once('end', close);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, close);
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : `RailTally MCP failed to start: ${String(err)}`);
    process.exit(1);
  }
}
