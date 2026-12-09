// Turns an uploaded file into what RailTally stores (decided 2026-11-24):
//
//  - The type comes from the file's own bytes, never from its name or the browser.
//  - Photos (JPEG, PNG, WebP, iPhone HEIC) are rotated upright, have all metadata (EXIF,
//    GPS, camera serials) removed, are capped at 3000 px on the long edge, and get a 400 px
//    WebP thumbnail. Only the cleaned copy is kept; the original is never written to disk.
//  - PDFs (receipts, manuals) are stored as uploaded: no thumbnail, metadata not cleaned.
//
// Runs in the server only (sharp is a native library); core never sees the bytes.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import sharp from 'sharp';

type Sharp = ReturnType<typeof sharp>;
/** The part of sharp's output info we use (its namespace types don't import cleanly under nodenext). */
type OutputInfo = { width: number; height: number };

const require = createRequire(import.meta.url);

export const MAX_EDGE_PX = 3000;
/**
 * Largest picture accepted, in pixels (security review 2026-11-30). A small file can describe a
 * huge picture that takes gigabytes to decode; 100 million covers any phone or camera photo.
 */
export const MAX_INPUT_PIXELS = 100_000_000;
export const THUMB_EDGE_PX = 400;

export type Kind = 'jpeg' | 'png' | 'webp' | 'heic' | 'pdf';

export class UnsupportedFileError extends Error {}

/** Recognizes the file type from its first bytes. */
export function sniff(bytes: Uint8Array): Kind | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') return 'png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(0, 5) === '%PDF-') return 'pdf';
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return 'heic';
  }
  return null;
}

export interface Processed {
  bytes: Buffer;
  thumbnail: Buffer | null;
  mimeType: string;
  sha256: string;
  widthPx: number | null;
  heightPx: number | null;
  metadataStripped: boolean;
}

interface HeicImage {
  width: number;
  height: number;
  decode: () => Promise<{ width: number; height: number; data: Uint8ClampedArray }>;
}

async function decodeHeic(bytes: Uint8Array): Promise<Sharp> {
  const heic = require('heic-decode') as {
    all: (o: { buffer: Uint8Array }) => Promise<HeicImage[] & { dispose: () => void }>;
  };
  const images = await heic.all({ buffer: bytes });
  let img: { width: number; height: number; data: Uint8ClampedArray };
  try {
    const first = images[0];
    // Check the size before decoding: the decoder makes the whole picture in memory.
    if (!first || first.width * first.height > MAX_INPUT_PIXELS) throw new UnsupportedFileError('too large');
    img = await first.decode();
  } finally {
    images.dispose();
  }
  return sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), {
    raw: { width: img.width, height: img.height, channels: 4 },
  });
}

export async function processUpload(input: Uint8Array): Promise<Processed> {
  const kind = sniff(input);
  if (!kind) throw new UnsupportedFileError('Only photos (JPEG, PNG, WebP, HEIC) and PDFs can be uploaded.');
  const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

  if (kind === 'pdf') {
    const bytes = Buffer.from(input);
    return {
      bytes,
      thumbnail: null,
      mimeType: 'application/pdf',
      sha256: sha(bytes),
      widthPx: null,
      heightPx: null,
      metadataStripped: false,
    };
  }

  let image: Sharp;
  try {
    // HEIC from a phone has its rotation applied by the decoder already.
    image =
      kind === 'heic'
        ? await decodeHeic(input)
        : sharp(input, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS }).rotate();
  } catch (err) {
    if (err instanceof UnsupportedFileError)
      throw new UnsupportedFileError('That picture is too large (over 100 megapixels).');
    throw new UnsupportedFileError("That image couldn't be read. It may be damaged.");
  }
  // sharp drops all metadata unless asked to keep it, so the output carries no EXIF/GPS.
  const resized = image.resize({ width: MAX_EDGE_PX, height: MAX_EDGE_PX, fit: 'inside', withoutEnlargement: true });
  const keepPng = kind === 'png'; // screenshots and scanned receipts stay lossless
  let out: { data: Buffer; info: OutputInfo };
  try {
    out = keepPng
      ? await resized.png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true })
      : await resized.jpeg({ quality: 88, mozjpeg: true }).toBuffer({ resolveWithObject: true });
  } catch {
    throw new UnsupportedFileError("That image couldn't be read. It may be damaged.");
  }
  const thumbnail = await sharp(out.data)
    .resize({ width: THUMB_EDGE_PX, height: THUMB_EDGE_PX, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 75 })
    .toBuffer();
  return {
    bytes: out.data,
    thumbnail,
    mimeType: keepPng ? 'image/png' : 'image/jpeg',
    sha256: sha(out.data),
    widthPx: out.info.width,
    heightPx: out.info.height,
    metadataStripped: true,
  };
}

/**
 * A thumbnail for a stored photo, made the same way as on upload; null for a PDF or anything
 * that isn't a picture (used after recovering a file, instead of trusting an archive's copy).
 */
export async function makeThumbnail(file: string): Promise<Buffer | null> {
  const bytes = await readFile(file);
  const kind = sniff(bytes);
  if (!kind || kind === 'pdf' || kind === 'heic') return null;
  try {
    return await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS })
      .resize({ width: THUMB_EDGE_PX, height: THUMB_EDGE_PX, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 75 })
      .toBuffer();
  } catch {
    return null;
  }
}
