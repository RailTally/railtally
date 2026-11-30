// Unzipping with a size limit (security review 2026-11-30). A zip file can be built to expand
// from a few MB to many GB ("zip bomb"); unzipping it in memory would take the server down.
// fflate sizes each file's output from the size the zip declares and never writes past it, so
// refusing any file (or total) declared larger than the limit caps the memory used, even for
// a file that lies about its size.

import { unzipSync } from 'fflate';

export class ZipTooLargeError extends Error {}

export interface ZipLimits {
  /** Most bytes all kept files may expand to together. */
  maxTotalBytes: number;
  /** Most files kept (after `keep`). */
  maxFiles?: number;
  /** Which files to unpack; others are skipped without being expanded. */
  keep?: (name: string) => boolean;
}

/** Like fflate's unzipSync, but throws ZipTooLargeError past the limits. */
export function unzipLimited(bytes: Uint8Array, limits: ZipLimits): Record<string, Uint8Array> {
  let total = 0;
  let count = 0;
  return unzipSync(bytes, {
    filter: (f) => {
      if (limits.keep && !limits.keep(f.name)) return false;
      count++;
      total += f.originalSize;
      if (limits.maxFiles !== undefined && count > limits.maxFiles) throw new ZipTooLargeError('too many files');
      if (total > limits.maxTotalBytes) throw new ZipTooLargeError('expands too large');
      return true;
    },
  });
}
