// The file store (Codex adversarial review 2026-12-09, batch 2): a shared file is only deleted
// when nothing uses it and nobody has just stored it, and every write is read back.

import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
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
  it("never deletes a file another collection has just stored, even when the purge's check said unused", async () => {
    const s = store();
    const b = bytes('receipt');
    const h = sha(b);
    // An upload in another collection stores the same bytes; it hasn't recorded them yet.
    await s.put(h, b, null);
    // The purge's reference check (made before the upload recorded its row) said nobody uses it.
    expect(await s.removeUnused(h, () => false)).toBe(false);
    expect(existsSync(s.filePath(h))).toBe(true);
  });

  it('deletes an unused file once it is no longer fresh, and keeps one that is used', async () => {
    const s = store();
    const b = bytes('old photo');
    const h = sha(b);
    await s.put(h, b, bytes('thumb'));
    vi.useFakeTimers({ now: Date.now() + 11 * 60 * 1000 });
    try {
      expect(await s.removeUnused(h, () => true)).toBe(false);
      expect(existsSync(s.filePath(h))).toBe(true);
      expect(await s.removeUnused(h, () => false)).toBe(true);
      expect(existsSync(s.filePath(h))).toBe(false);
      expect(existsSync(s.thumbPath(h))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a delete and a store of the same file never interleave', async () => {
    const s = store();
    const b = bytes('shared');
    const h = sha(b);
    await s.put(h, b, null);
    vi.useFakeTimers({ now: Date.now() + 11 * 60 * 1000, toFake: ['Date'] });
    try {
      // Started together: whichever runs second sees the other's result, so the file ends up there.
      const removing = s.removeUnused(h, () => false);
      const storing = s.put(h, b, null);
      await Promise.all([removing, storing]);
      expect(existsSync(s.filePath(h))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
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
