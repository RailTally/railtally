// Unzipping with a size limit (security review 2026-11-30). A zip file can be built to expand
// from a few MB to many GB ("zip bomb"); unzipping it in memory would take the server down.
// fflate sizes each file's output from the size the zip declares and never writes past it, so
// refusing any file (or total) declared larger than the limit caps the memory used, even for
// a file that lies about its size. Stored files are the exception: fflate copies them at their
// compressed size, so that counts too.

import { unzipSync } from 'fflate';

export class ZipTooLargeError extends Error {}
/** A file inside the zip is named like a path outside it (Codex review #18). */
export class ZipPathError extends Error {}

export interface ZipLimits {
  /** Most bytes all kept files may expand to together. */
  maxTotalBytes: number;
  /** Most files kept (after `keep`). */
  maxFiles?: number;
  /** Which files to unpack; others are skipped without being expanded. */
  keep?: (name: string) => boolean;
}

/**
 * A name that would point outside the folder it's unpacked into, if anything ever wrote it to
 * disk or zipped it again (the JMRI exports copy names from the upload): an absolute path, a
 * drive letter, a backslash, or a `..` part.
 */
export function unsafeZipName(name: string): boolean {
  return (
    name.startsWith('/') ||
    name.includes('\\') ||
    /^[a-z]:/i.test(name) ||
    name.split('/').some((part) => part === '..') ||
    name.includes('\u0000')
  );
}

/** Like fflate's unzipSync, but throws ZipTooLargeError past the limits and ZipPathError for unsafe names. */
export function unzipLimited(bytes: Uint8Array, limits: ZipLimits): Record<string, Uint8Array> {
  let total = 0;
  let count = 0;
  return unzipSync(bytes, {
    filter: (f) => {
      if (unsafeZipName(f.name)) throw new ZipPathError('unsafe name');
      if (limits.keep && !limits.keep(f.name)) return false;
      count++;
      // A stored (uncompressed) file comes out at its compressed size, whatever size it declares,
      // so count the larger of the two (Codex review #15).
      total += Math.max(f.originalSize, f.size);
      if (limits.maxFiles !== undefined && count > limits.maxFiles) throw new ZipTooLargeError('too many files');
      if (total > limits.maxTotalBytes) throw new ZipTooLargeError('expands too large');
      return true;
    },
  });
}
