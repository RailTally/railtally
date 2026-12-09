// Content-addressed file storage under the attachments folder:
//
//   attachments/ab/cd/abcd…            the stored file (cleaned photo, or the PDF)
//   attachments/thumbs/ab/cd/abcd….webp its thumbnail
//
// Writes go to a temporary file first and are renamed into place, so a crash never leaves
// a half-written file under a real name. Same bytes → same path → stored once.

import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export class FileStore {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private check(sha256: string): void {
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('not a sha256');
  }

  filePath(sha256: string): string {
    this.check(sha256);
    return path.join(this.root, sha256.slice(0, 2), sha256.slice(2, 4), sha256);
  }

  thumbPath(sha256: string): string {
    this.check(sha256);
    return path.join(this.root, 'thumbs', sha256.slice(0, 2), sha256.slice(2, 4), `${sha256}.webp`);
  }

  private async writeOnce(target: string, bytes: Uint8Array): Promise<void> {
    try {
      if ((await stat(target)).isFile()) return; // already stored
    } catch {}
    await mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(temp, bytes);
    await rename(temp, target);
  }

  async put(sha256: string, bytes: Uint8Array, thumbnail: Uint8Array | null): Promise<void> {
    await this.writeOnce(this.filePath(sha256), bytes);
    if (thumbnail) await this.writeOnce(this.thumbPath(sha256), thumbnail);
  }

  /** Stores a thumbnail for a file already in place (made again after a recovery). */
  async putThumbnail(sha256: string, thumbnail: Uint8Array): Promise<void> {
    await this.writeOnce(this.thumbPath(sha256), thumbnail);
  }

  /** Deletes a file and its thumbnail (Empty trash). Missing files are fine. */
  async remove(sha256: string): Promise<void> {
    this.check(sha256);
    await rm(this.filePath(sha256), { force: true });
    await rm(this.thumbPath(sha256), { force: true });
  }

  async read(sha256: string, thumb = false): Promise<Buffer | null> {
    try {
      return await readFile(thumb ? this.thumbPath(sha256) : this.filePath(sha256));
    } catch {
      return null;
    }
  }
}
