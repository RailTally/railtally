// The archive zip writer (pre-beta review, 2026-12-10): classic zips while everything fits,
// ZIP64 past 65,535 files (and 4 GB, which tests can't make, so the ZIP64 forms are also forced).

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, runMigrations } from '@railtally/db';
import { strFromU8, strToU8, Unzip, UnzipInflate, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { createArchive, extractArchive } from '../src/archive.ts';
import { entriesEnd, ZipWriter } from '../src/zip-writer.ts';

async function build(files: [string, string, boolean][], force64 = false): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const zip = new ZipWriter(async (c) => {
    chunks.push(c);
  }, force64);
  for (const [name, text, compress] of files) await zip.add(name, strToU8(text), compress);
  await zip.finish();
  return Buffer.concat(chunks);
}

/** The streaming reader a restore uses: it reads each file's own header, in order. */
function streamRead(bytes: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  const unzip = new Unzip((file) => {
    const parts: Uint8Array[] = [];
    file.ondata = (err, data, last) => {
      if (err) throw err;
      parts.push(data);
      if (last) out[file.name] = strFromU8(Buffer.concat(parts));
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  unzip.push(bytes, true);
  return out;
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

describe('ZipWriter', () => {
  const files: [string, string, boolean][] = [
    ['railtally.sqlite', 'a database '.repeat(500), true],
    ['attachments/originals/ab/photo.jpg', 'jpeg bytes', false],
    ['attachments/naïve-ünïcode.txt', 'name in UTF-8', true],
    ['manifest.json', '{"app":"RailTally"}', true],
  ];
  const expected = Object.fromEntries(files.map(([n, t]) => [n, t]));

  it('writes a classic zip both readers agree on', async () => {
    const bytes = await build(files);
    expect(streamRead(bytes)).toEqual(expected);
    const listed = unzipSync(bytes);
    expect(Object.fromEntries(Object.entries(listed).map(([n, d]) => [n, strFromU8(d)]))).toEqual(expected);
    // No ZIP64 end record when nothing needs one.
    expect(view(bytes).getUint32(bytes.length - 22, true)).toBe(0x06054b50);
    expect(view(bytes).getUint32(bytes.length - 42, true)).not.toBe(0x07064b50);
  });

  it('writes the ZIP64 forms readably (as a file or archive past 4 GB gets them)', async () => {
    const bytes = await build(files, true);
    expect(streamRead(bytes)).toEqual(expected);
    const listed = unzipSync(bytes);
    expect(Object.fromEntries(Object.entries(listed).map(([n, d]) => [n, strFromU8(d)]))).toEqual(expected);
    const v = view(bytes);
    expect(v.getUint32(bytes.length - 42, true)).toBe(0x07064b50); // ZIP64 locator
    expect(v.getUint32(bytes.length - 22 + 16, true)).toBe(0xffffffff); // classic offset: see ZIP64
    expect(v.getUint32(18, true)).toBe(0xffffffff); // first file's sizes are in its ZIP64 field
  });

  it('counts past 65,535 files (the classic count wrapped to 0 here)', async () => {
    const many: [string, string, boolean][] = [];
    for (let i = 0; i < 70_000; i++) many.push([`attachments/thumbs/${i}.webp`, String(i), false]);
    const bytes = await build(many);
    const v = view(bytes);
    expect(v.getUint16(bytes.length - 22 + 10, true)).toBe(0xffff);
    const record = Number(v.getBigUint64(bytes.length - 42 + 8, true));
    expect(v.getUint32(record, true)).toBe(0x06064b50);
    expect(Number(v.getBigUint64(record + 32, true))).toBe(70_000);
    const listed = unzipSync(bytes);
    expect(Object.keys(listed)).toHaveLength(70_000);
    expect(strFromU8(listed['attachments/thumbs/69999.webp'] as Uint8Array)).toBe('69999');
  }, 60_000);

  it('makes an archive in the ZIP64 form that a restore unpacks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-zip64-'));
    try {
      const db = openDatabase(join(dir, 'railtally.sqlite'));
      runMigrations(db, { backupDir: null });
      const made = await createArchive(db, {
        attachmentsDir: join(dir, 'attachments'),
        folder: join(dir, 'archives'),
        label: 'manual',
        version: 'test',
        zip64Always: true,
      });
      db.$client.close();
      const zip = join(dir, 'archives', made.name);
      expect(readFileSync(zip).readUInt32LE(made.sizeBytes - 42)).toBe(0x07064b50);
      await expect(extractArchive(zip, join(dir, 'out'))).resolves.toMatchObject({ app: 'RailTally', label: 'manual' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('adds a file from disk, packed or stored, and removes its packed copy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-zipfile-'));
    try {
      const file = join(dir, 'big.sqlite');
      const text = 'rows and rows '.repeat(200_000);
      writeFileSync(file, text);
      for (const compress of [true, false]) {
        const chunks: Uint8Array[] = [];
        const zip = new ZipWriter(async (c) => {
          chunks.push(c);
        });
        await zip.addFile('railtally.sqlite', file, compress);
        await zip.finish();
        const bytes = Buffer.concat(chunks);
        expect(streamRead(bytes)).toEqual({ 'railtally.sqlite': text });
        expect(bytes.length < text.length).toBe(compress);
        expect(existsSync(`${file}.deflated`)).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('finds where the file entries end, classic or ZIP64, and nothing in a file that is no zip', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-zipend-'));
    try {
      for (const force64 of [false, true]) {
        const bytes = await build(files, force64);
        const file = join(dir, `z${force64}.zip`);
        writeFileSync(file, bytes);
        const end = await entriesEnd(file);
        expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(end ?? -1, true)).toBe(0x02014b50);
        expect(streamRead(bytes.subarray(0, end ?? 0))).toEqual(expected);
      }
      // A comment holding a fake end record (offset 0, size 0) is passed over.
      const bytes = await build(files);
      const fake = Buffer.alloc(22);
      fake.writeUInt32LE(0x06054b50, 0);
      const real = Buffer.from(bytes);
      real.writeUInt16LE(fake.length, real.length - 2);
      writeFileSync(join(dir, 'fake.zip'), Buffer.concat([real, fake]));
      expect(await entriesEnd(join(dir, 'fake.zip'))).toBe(await entriesEnd(join(dir, 'zfalse.zip')));
      writeFileSync(join(dir, 'not.zip'), 'just some text, no end record here at all');
      expect(await entriesEnd(join(dir, 'not.zip'))).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('restores an archive whose end bytes look like a file header (Antigravity review of 1227c0f)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-zipghost-'));
    try {
      const db = openDatabase(join(dir, 'railtally.sqlite'));
      runMigrations(db, { backupDir: null });
      const made = await createArchive(db, {
        attachmentsDir: join(dir, 'attachments'),
        folder: join(dir, 'archives'),
        label: 'manual',
        version: 'test',
      });
      db.$client.close();
      const zip = join(dir, 'archives', made.name);
      // A zip comment holding a local file header signature with short length fields: a reader
      // scanning past the last file finds a "file" named "y" here.
      const comment = Buffer.concat([
        Buffer.from('PK\x03\x04'),
        Buffer.alloc(22, 0x78),
        Buffer.from([1, 0, 0, 0]),
        Buffer.from('yz'),
      ]);
      const bytes = readFileSync(zip);
      bytes.writeUInt16LE(comment.length, bytes.length - 2);
      writeFileSync(zip, Buffer.concat([bytes, comment]));
      await expect(extractArchive(zip, join(dir, 'out'))).resolves.toMatchObject({ app: 'RailTally' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads a classic zip of exactly 65,535 files, as older versions wrote them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-zip65535-'));
    try {
      const all: Record<string, Uint8Array> = {};
      for (let i = 0; i < 65_535; i++) all[`f${i}`] = strToU8(String(i));
      const bytes = zipSync(all, { level: 0 });
      expect(Buffer.from(bytes).readUInt16LE(bytes.length - 22 + 10)).toBe(0xffff);
      writeFileSync(join(dir, 'old.zip'), bytes);
      const end = await entriesEnd(join(dir, 'old.zip'));
      expect(end).not.toBeNull();
      expect(Buffer.from(bytes).readUInt32LE(end ?? 0)).toBe(0x02014b50);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
