import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createItem } from '@railtally/core';
import { openDatabase, runMigrations, schema } from '@railtally/db';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError } from '../src/config.ts';
import { openForMcp, pickCollection, requestedCollection } from '../src/mcp/stdio.ts';
import { cleanups, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));

/** A data folder holding a migrated database with the given collections (one item each). */
function dataDir(collectionNames: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'railtally-mcp-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'railtally.sqlite');
  const db = openDatabase(dbPath);
  runMigrations(db, { backupDir: null });
  const ids = collectionNames.map((name) => {
    const c = db.insert(schema.collections).values({ name, baseCurrency: 'USD' }).returning().get();
    createItem(
      db,
      { collectionId: c.id, actor: { kind: 'system' } },
      {
        category: 'locomotive',
        name: `${name} GP38-2`,
        status: 'owned',
      },
    );
    return c.id;
  });
  db.$client.close();
  return { dir, dbPath, ids };
}

describe('stdio collection choice', () => {
  it('reads --collection or RAILTALLY_MCP_COLLECTION', () => {
    expect(requestedCollection(['--stdio', '--collection', 'abc'], {})).toBe('abc');
    expect(requestedCollection(['--stdio'], { RAILTALLY_MCP_COLLECTION: 'xyz' })).toBe('xyz');
    expect(requestedCollection(['--stdio'], {})).toBeNull();
    expect(() => requestedCollection(['--collection'], {})).toThrow(ConfigError);
  });

  it('uses the only collection, and asks when there are several', () => {
    const one = dataDir(['Trains']);
    const db1 = openForMcp(one.dbPath);
    cleanups.push(() => {
      db1.$client.close();
    });
    expect(pickCollection(db1, null)).toEqual({ id: one.ids[0], name: 'Trains' });

    const two = dataDir(['HO layout', 'N layout']);
    const db2 = openForMcp(two.dbPath);
    cleanups.push(() => {
      db2.$client.close();
    });
    expect(() => pickCollection(db2, null)).toThrow(/2 collections/);
    expect(pickCollection(db2, two.ids[1] ?? null).name).toBe('N layout');
    expect(() => pickCollection(db2, 'nope')).toThrow(/No collection with id nope/);
  });

  it('opens read-only and refuses a missing database', () => {
    const { dbPath } = dataDir(['Trains']);
    const db = openForMcp(dbPath);
    cleanups.push(() => {
      db.$client.close();
    });
    expect(() => db.$client.exec("update collections set name = 'x'")).toThrow(/readonly|query_only|attempt to write/i);
    expect(() => openForMcp(join(tmpdir(), 'no-such-railtally', 'railtally.sqlite'))).toThrow(/No database/);
  });
});

describe('main.ts --stdio', () => {
  it('serves the read-only tools to a real MCP client', async () => {
    const { dir, ids } = dataDir(['Trains', 'Garden']);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [MAIN, '--stdio', '--collection', ids[0] as string],
      env: { ...(process.env as Record<string, string>), RAILTALLY_DATA_DIR: dir },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(transport);
    cleanups.push(() => client.close());
    expect((await client.listTools()).tools.map((t) => t.name)).toContain('search_items');
    const res = await client.callTool({ name: 'search_items', arguments: { query: 'GP38' } });
    const data = JSON.parse((res.content as { text: string }[])[0]?.text ?? '{}');
    expect(data.items.map((i: { name: string }) => i.name)).toEqual(['Trains GP38-2']);
  }, 30_000);
});
