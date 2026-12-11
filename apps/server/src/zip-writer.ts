// A small zip writer for whole-install archives, with ZIP64 (pre-beta review, 2026-12-10).
//
// fflate's writer only has the classic zip fields: past 65,535 files the count wraps, and past
// 4 GB the sizes and offsets overflow, so a large archive came out broken while reporting
// success. Photos are kept as taken, so a few thousand of them pass 4 GB. This writer uses the
// classic fields while everything fits and the ZIP64 ones where it doesn't (APPNOTE 6.3.10,
// §4.3.14-16, §4.5.3), which every current unzip tool reads, as does fflate's reader (restore).
//
// Each file is given whole (its size and CRC are known before its header is written), so no data
// descriptors are needed. Names are UTF-8 (flag bit 11).

import { promisify } from 'node:util';
import { crc32, deflateRaw } from 'node:zlib';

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
  const year = Math.max(1980, d.getFullYear());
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
    if (this.finished) throw new Error('zip already finished');
    const name = Buffer.from(entry, 'utf8');
    // Off the main thread: a large database would otherwise stall the server while it packs.
    const body = compress ? await deflate(data, { level: 6 }) : data;
    const { time, date } = dosTime(new Date());
    const file: Written = {
      name,
      method: compress ? 8 : 0,
      crc: crc32(data),
      compressed: body.length,
      size: data.length,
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
    await this.out(body);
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
    const need64 = this.force64 || count >= MAX16 || dirSize >= MAX32 || start >= MAX32;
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
