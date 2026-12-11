// A small zip writer for whole-install archives, with ZIP64 (pre-beta review, 2026-12-10).
//
// fflate's writer only has the classic zip fields: past 65,535 files the count wraps, and past
// 4 GB the sizes and offsets overflow, so a large archive came out broken while reporting
// success. Photos are kept as taken, so a few thousand of them pass 4 GB. This writer uses the
// classic fields while everything fits and the ZIP64 ones where it doesn't (APPNOTE 6.3.10,
// §4.3.14-16, §4.5.3), which every current unzip tool reads, as does fflate's reader (restore).
//
// Each file's size and CRC are known before its header is written, so no data descriptors are
// needed: small files are given whole, and a large one (the database) is packed to a side file
// first (`addFile`). Names are UTF-8 (flag bit 11).

import { createReadStream, createWriteStream } from 'node:fs';
import { open, rm, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { crc32, createDeflateRaw, deflateRaw } from 'node:zlib';

const deflate = promisify(deflateRaw);

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

interface Written {
  name: Buffer;
  method: number;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
  time: number;
  date: number;
}

/** DOS date and time (local), as zip headers keep them. */
function dosTime(d: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

export class ZipWriter {
  private offset = 0;
  private readonly files: Written[] = [];
  private finished = false;

  /**
   * `write` gets the zip's bytes in order and resolves when they may be followed by more (a
   * stream's drain). `force64` writes the ZIP64 forms everywhere: for tests, which can't make
   * 4 GB archives.
   */
  private readonly write: (bytes: Uint8Array) => Promise<void>;
  private readonly force64: boolean;

  constructor(write: (bytes: Uint8Array) => Promise<void>, force64 = false) {
    this.write = write;
    this.force64 = force64;
  }

  private async out(bytes: Uint8Array): Promise<void> {
    this.offset += bytes.length;
    await this.write(bytes);
  }

  /** Adds one file: deflated when `compress`, else stored as it is (photos are already compressed). */
  async add(entry: string, data: Uint8Array, compress: boolean): Promise<void> {
    // Off the main thread: a large file would otherwise stall the server while it packs.
    const body = compress ? await deflate(data, { level: 6 }) : data;
    await this.header(entry, compress, crc32(data), data.length, body.length);
    await this.out(body);
  }

  /**
   * Adds a file from disk without holding it in memory (Node can't read a file past 2 GB at
   * once): deflated to `<file>.deflated` first when `compress`, so its packed size is known
   * before its header, then copied in. The file must not change meanwhile.
   */
  async addFile(entry: string, file: string, compress: boolean): Promise<void> {
    let crc = 0;
    let size = 0;
    const count = async function* (source: AsyncIterable<Buffer>) {
      for await (const chunk of source) {
        crc = crc32(chunk, crc);
        size += chunk.length;
        yield chunk;
      }
    };
    const packed = `${file}.deflated`;
    try {
      if (compress)
        await pipeline(createReadStream(file), count, createDeflateRaw({ level: 6 }), createWriteStream(packed));
      else for await (const _ of count(createReadStream(file))) void _;
      const source = compress ? packed : file;
      const compressed = (await stat(source)).size;
      await this.header(entry, compress, crc, size, compressed);
      let copied = 0;
      for await (const chunk of createReadStream(source) as AsyncIterable<Buffer>) {
        copied += chunk.length;
        await this.out(chunk);
      }
      // Never a header that doesn't match the bytes after it.
      if (copied !== compressed) throw new Error(`${entry} changed while it was being archived`);
    } finally {
      if (compress) await rm(packed, { force: true });
    }
  }

  private async header(entry: string, compress: boolean, crc: number, size: number, compressed: number): Promise<void> {
    if (this.finished) throw new Error('zip already finished');
    const name = Buffer.from(entry, 'utf8');
    if (name.length > MAX16) throw new Error('zip entry name too long');
    const { time, date } = dosTime(new Date());
    const file: Written = {
      name,
      method: compress ? 8 : 0,
      crc,
      compressed,
      size,
      offset: this.offset,
      time,
      date,
    };
    // A local header's ZIP64 field holds both sizes, or neither (APPNOTE 4.5.3).
    const big = this.force64 || file.size >= MAX32 || file.compressed >= MAX32;
    const extra = big ? Buffer.alloc(20) : Buffer.alloc(0);
    if (big) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(16, 2);
      extra.writeBigUInt64LE(BigInt(file.size), 4);
      extra.writeBigUInt64LE(BigInt(file.compressed), 12);
    }
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(big ? 45 : 20, 4); // version needed
    head.writeUInt16LE(0x0800, 6); // UTF-8 names
    head.writeUInt16LE(file.method, 8);
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(date, 12);
    head.writeUInt32LE(file.crc, 14);
    head.writeUInt32LE(big ? MAX32 : file.compressed, 18);
    head.writeUInt32LE(big ? MAX32 : file.size, 22);
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(extra.length, 28);
    await this.out(Buffer.concat([head, name, extra]));
    this.files.push(file);
  }

  /** Writes the central directory and the end records. */
  async finish(): Promise<void> {
    if (this.finished) throw new Error('zip already finished');
    this.finished = true;
    const start = this.offset;
    for (const f of this.files) {
      // Only the fields that don't fit go in the ZIP64 field, in this order (APPNOTE 4.5.3).
      const wide: bigint[] = [];
      const size64 = this.force64 || f.size >= MAX32;
      const comp64 = this.force64 || f.compressed >= MAX32;
      const off64 = this.force64 || f.offset >= MAX32;
      if (size64) wide.push(BigInt(f.size));
      if (comp64) wide.push(BigInt(f.compressed));
      if (off64) wide.push(BigInt(f.offset));
      const extra = wide.length ? Buffer.alloc(4 + 8 * wide.length) : Buffer.alloc(0);
      if (wide.length) {
        extra.writeUInt16LE(0x0001, 0);
        extra.writeUInt16LE(8 * wide.length, 2);
        for (const [i, v] of wide.entries()) extra.writeBigUInt64LE(v, 4 + 8 * i);
      }
      const version = wide.length ? 45 : 20;
      const head = Buffer.alloc(46);
      head.writeUInt32LE(0x02014b50, 0);
      head.writeUInt16LE(version, 4); // made by (MS-DOS attributes)
      head.writeUInt16LE(version, 6); // needed
      head.writeUInt16LE(0x0800, 8);
      head.writeUInt16LE(f.method, 10);
      head.writeUInt16LE(f.time, 12);
      head.writeUInt16LE(f.date, 14);
      head.writeUInt32LE(f.crc, 16);
      head.writeUInt32LE(comp64 ? MAX32 : f.compressed, 20);
      head.writeUInt32LE(size64 ? MAX32 : f.size, 24);
      head.writeUInt16LE(f.name.length, 28);
      head.writeUInt16LE(extra.length, 30);
      // comment length, disk number, internal and external attributes: 0
      head.writeUInt32LE(off64 ? MAX32 : f.offset, 42);
      await this.out(Buffer.concat([head, f.name, extra]));
    }
    const dirSize = this.offset - start;
    const count = this.files.length;
    // Also when any one file needed ZIP64: some readers only look for its fields when the ZIP64
    // end record is there (Antigravity review of 1227c0f).
    const anyBig = this.files.some((f) => f.size >= MAX32 || f.compressed >= MAX32 || f.offset >= MAX32);
    const need64 = this.force64 || anyBig || count >= MAX16 || dirSize >= MAX32 || start >= MAX32;
    if (need64) {
      const at = this.offset;
      const record = Buffer.alloc(56);
      record.writeUInt32LE(0x06064b50, 0);
      record.writeBigUInt64LE(44n, 4); // size of the rest of this record
      record.writeUInt16LE(45, 12);
      record.writeUInt16LE(45, 14);
      // this disk, disk with the directory: 0
      record.writeBigUInt64LE(BigInt(count), 24);
      record.writeBigUInt64LE(BigInt(count), 32);
      record.writeBigUInt64LE(BigInt(dirSize), 40);
      record.writeBigUInt64LE(BigInt(start), 48);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x07064b50, 0);
      locator.writeBigUInt64LE(BigInt(at), 8);
      locator.writeUInt32LE(1, 16); // total disks
      await this.out(Buffer.concat([record, locator]));
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(need64 ? MAX16 : count, 8);
    end.writeUInt16LE(need64 ? MAX16 : count, 10);
    end.writeUInt32LE(need64 ? MAX32 : dirSize, 12);
    end.writeUInt32LE(need64 ? MAX32 : start, 16);
    await this.out(end);
  }
}

/**
 * Where a zip's central directory starts: the end of its file entries. fflate's streaming reader,
 * after a file whose size its header gives, looks for the next file's signature byte by byte, so
 * bytes in the central directory (a name, a CRC, an offset) could read as a file that isn't there
 * (Antigravity review of 1227c0f). Readers feed it only the bytes before this point. Null when the
 * file has no readable end record (cut short, or not a zip).
 */
export async function entriesEnd(zipPath: string): Promise<number | null> {
  const fh = await open(zipPath, 'r');
  try {
    const { size } = await fh.stat();
    // The end record (22 bytes) plus a comment of up to 65,535, and the ZIP64 locator before it.
    const tailLength = Math.min(size, 22 + MAX16 + 20);
    const tail = Buffer.alloc(tailLength);
    await fh.read(tail, 0, tailLength, size - tailLength);
    // A comment may hold bytes that look like an end record: a candidate counts only when its
    // directory runs exactly up to it (Codex review of eea7abc); otherwise the scan goes on.
    for (let at = tailLength - 22; at >= 0; at--) {
      if (tail.readUInt32LE(at) !== 0x06054b50) continue;
      if (at + 22 + tail.readUInt16LE(at + 20) !== tailLength) continue;
      const endAt = size - tailLength + at;
      const count = tail.readUInt16LE(at + 10);
      const dirSize = tail.readUInt32LE(at + 12);
      const dirStart = tail.readUInt32LE(at + 16);
      // Classic fields that fit count even with a count of 65,535 and no ZIP64 record (older
      // versions wrote exactly that many files that way: Codex review of 05fe829).
      if (dirSize !== MAX32 && dirStart !== MAX32 && dirStart + dirSize === endAt) return dirStart;
      if (count !== MAX16 && dirSize !== MAX32 && dirStart !== MAX32) continue;
      // ZIP64: the locator just before the end record points to the ZIP64 end record, which
      // sits just before the locator.
      if (at < 20 || tail.readUInt32LE(at - 20) !== 0x07064b50) continue;
      const locatorAt = endAt - 20;
      const recordAt = Number(tail.readBigUInt64LE(at - 20 + 8));
      if (recordAt + 56 > locatorAt) continue;
      const record = Buffer.alloc(56);
      await fh.read(record, 0, 56, recordAt);
      if (record.readUInt32LE(0) !== 0x06064b50) continue;
      if (recordAt + 12 + Number(record.readBigUInt64LE(4)) !== locatorAt) continue;
      const start64 = Number(record.readBigUInt64LE(48));
      if (start64 + Number(record.readBigUInt64LE(40)) === recordAt) return start64;
    }
    return null;
  } finally {
    await fh.close();
  }
}
