// The file store (Codex adversarial review 2026-12-09, batch 2): a shared file is only deleted
// when nothing uses it and nobody has just stored it, and every write is read back.

import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FileStore } from '../src/files/store.ts';

/** When set, reading a file back gives altered bytes (a disk that mangles writes). */
const mangle = { on: false };
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    readFile: async (...args: Parameters<typeof real.readFile>) => {
      const got = (await real.readFile(...args)) as Buffer;
      return mangle.on ? Buffer.from(got.map((x) => x ^ 1)) : got;
    },
  };
});

const bytes = (text: string) => new TextEncoder().encode(text);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const store = () => new FileStore(mkdtempSync(path.join(tmpdir(), 'rt-store-')));

describe('the file store', () => {
  it("never deletes a file another collection is still saving, and deletes it once that's done if unused", async () => {
    const s = store();
    const b = bytes('receipt');
    const h = sha(b);
    // An upload in another collection stores the same bytes; it hasn't recorded them yet.
    const release = await s.put(h, b, null);
    // The purge's reference check (made before the upload recorded its row) said nobody uses it.
    expect(await s.removeUnused(h, () => false)).toBe(false);
    expect(existsSync(s.filePath(h))).toBe(true);
    // The upload gave up: the waiting deletion happens then (checked again).
    release();
    await s.idle(h);
    expect(existsSync(s.filePath(h))).toBe(false);
  });

  it('keeps a file the database records once the hold ends, and deletes an unused one at once', async () => {
    const s = store();
    const b = bytes('photo');
    const h = sha(b);
    let recorded = false;
    await s.putAndRecord(h, b, bytes('thumb'), () => {
      recorded = true;
    });
    expect(await s.removeUnused(h, () => recorded)).toBe(false);
    expect(existsSync(s.filePath(h))).toBe(true);
    recorded = false;
    expect(await s.removeUnused(h, () => recorded)).toBe(true);
    expect(existsSync(s.filePath(h))).toBe(false);
    expect(existsSync(s.thumbPath(h))).toBe(false);
  });

  it('holds every file of a long import until it ends, however long it takes (Codex adversarial review of 454b522)', async () => {
    const s = store();
    const first = bytes('first photo');
    const h = sha(first);
    const releases = [await s.put(h, first, null)];
    // Asks the database, as the real check does: nothing records the file yet.
    let inUse = false;
    // Much later, still importing: another collection empties its trash of the same file.
    vi.useFakeTimers({ now: Date.now() + 60 * 60 * 1000, toFake: ['Date'] });
    try {
      expect(await s.removeUnused(h, () => inUse)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    expect(existsSync(s.filePath(h))).toBe(true);
    // The import records it, then lets go: the waiting deletion asks again and keeps it.
    inUse = true;
    for (const r of releases) r();
    await s.idle(h);
    expect(existsSync(s.filePath(h))).toBe(true);
    inUse = false;
    expect(await s.removeUnused(h, () => inUse)).toBe(true);
  });

  it('the start-up sweep also clears a thumbnail whose photo is already gone (Codex review of d98d3c6)', async () => {
    const s = store();
    const b = bytes('half deleted');
    const h = sha(b);
    (await s.put(h, b, bytes('thumb')))();
    rmSync(s.filePath(h));
    expect(await s.removeOrphans(() => false)).toBe(1);
    expect(existsSync(s.thumbPath(h))).toBe(false);
  });

  it('the start-up sweep removes stored files nothing uses, and nothing else', async () => {
    const s = store();
    const used = bytes('used');
    const unused = bytes('unused');
    (await s.put(sha(used), used, null))();
    (await s.put(sha(unused), unused, bytes('t')))();
    const held = bytes('held');
    const release = await s.put(sha(held), held, null);
    expect(await s.removeOrphans((h) => h === sha(used))).toBe(1);
    expect(existsSync(s.filePath(sha(used)))).toBe(true);
    expect(existsSync(s.filePath(sha(unused)))).toBe(false);
    expect(existsSync(s.thumbPath(sha(unused)))).toBe(false);
    expect(existsSync(s.filePath(sha(held)))).toBe(true);
    release();
  });

  it('a delete and a store of the same file never interleave', async () => {
    const s = store();
    const b = bytes('shared');
    const h = sha(b);
    (await s.put(h, b, null))();
    // Started together: the store holds the file, so the delete waits and then sees it in use.
    const storing = s.putAndRecord(h, b, null, () => undefined);
    const removing = s.removeUnused(h, () => false);
    await Promise.all([removing, storing]);
    await s.idle(h);
    // Nothing recorded it, so once the store let go the waiting delete removed it: never a
    // half state where the store thought it was there and it wasn't.
    expect(existsSync(s.filePath(h))).toBe(false);
  });

  it("refuses to keep a write that doesn't read back the same, and leaves no file behind", async () => {
    const s = store();
    const b = bytes('photo bytes');
    const h = sha(b);
    mangle.on = true;
    try {
      await expect(s.put(h, b, null)).rejects.toThrow(/didn't read back/);
    } finally {
      mangle.on = false;
    }
    expect(existsSync(s.filePath(h))).toBe(false);
    expect(readdirSync(path.dirname(s.filePath(h)))).toEqual([]);
  });
});
