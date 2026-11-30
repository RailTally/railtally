import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { MAX_INPUT_PIXELS, processUpload, UnsupportedFileError } from '../src/files/images.ts';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Buffer) => {
  let c = 0xffffffff;
  for (const b of buf) c = (crcTable[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

/** A tiny PNG file whose header claims a picture of width × height (grey, 8 bit). */
function pngClaiming(width: number, height: number): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(Buffer.alloc(16))),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

describe('photo processing limits', () => {
  it('refuses a small file that claims a huge picture, without decoding it', async () => {
    expect(20_000 * 20_000).toBeGreaterThan(MAX_INPUT_PIXELS);
    const started = Date.now();
    await expect(processUpload(pngClaiming(20_000, 20_000))).rejects.toThrow(UnsupportedFileError);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
