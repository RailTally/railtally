// Content-addressed file storage under the attachments folder:
//
//   attachments/ab/cd/abcd…            the stored file (cleaned photo, or the PDF)
//   attachments/thumbs/ab/cd/abcd….webp its thumbnail
//
// Writes go to a temporary file first, are read back and compared, and are renamed into place,
// so a crash or a bad disk never leaves a half-written or wrong file under a real name. Same
// bytes → same path → stored once.
//
// One file can be shared by several collections, so a file is only deleted after checking,
// under a lock for that file, that nothing uses it and nobody has just stored it (an upload
// stores the bytes a moment before it records them in the database; Codex adversarial review
// 2026-12-09, batch 2).

import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** How long a just-stored file is never deleted: far longer than an upload takes to record it. */
const JUST_STORED_MS = 10 * 60 * 1000;

/** Per file (across every FileStore on the same folder): the work queued on it, and when it was last stored. */
const queues = new Map<string, Promise<unknown>>();
const storedAt = new Map<string, number>();

/** Runs `work` once nothing else is running on the same file. */
async function exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
  const before = queues.get(key) ?? Promise.resolve();
  const run = before.then(work, work);
  const tail = run.catch(() => undefined);
  queues.set(key, tail);
  try {
    return await run;
  } finally {
    if (queues.get(key) === tail) queues.delete(key);
  }
}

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

  private key(sha256: string): string {
    return this.filePath(sha256);
  }

  private async writeOnce(target: string, bytes: Uint8Array): Promise<void> {
    try {
      if ((await stat(target)).isFile()) return; // already stored
    } catch {}
    await mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      await writeFile(temp, bytes);
      // Read back before it gets its real name: a disk that drops or mangles writes is caught
      // now, while the upload can still say so, not months later in a backup.
      const back = await readFile(temp);
      if (!back.equals(bytes)) throw new Error(`The file written to ${temp} didn't read back the same`);
      await rename(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
  }

  async put(sha256: string, bytes: Uint8Array, thumbnail: Uint8Array | null): Promise<void> {
    await exclusive(this.key(sha256), async () => {
      const now = Date.now();
      storedAt.set(this.key(sha256), now);
      if (storedAt.size > 1000) for (const [k, at] of storedAt) if (now - at >= JUST_STORED_MS) storedAt.delete(k);
      await this.writeOnce(this.filePath(sha256), bytes);
      if (thumbnail) await this.writeOnce(this.thumbPath(sha256), thumbnail);
    });
  }

  /** Stores a thumbnail for a file already in place (made again after a recovery). */
  async putThumbnail(sha256: string, thumbnail: Uint8Array): Promise<void> {
    await exclusive(this.key(sha256), () => this.writeOnce(this.thumbPath(sha256), thumbnail));
  }

  /**
   * Deletes a file and its thumbnail if, checked under the file's lock, `inUse()` says nothing
   * refers to it and it wasn't just stored (an upload about to record it). Returns whether it
   * was deleted. Missing files are fine. `evenIfJustStored`: for files that must go (old JMRI
   * files holding CVs, rule 9); nothing stores those bytes any more, and "in use" still counts.
   */
  async removeUnused(
    sha256: string,
    inUse: () => boolean,
    opts: { evenIfJustStored?: boolean } = {},
  ): Promise<boolean> {
    this.check(sha256);
    return exclusive(this.key(sha256), async () => {
      const at = storedAt.get(this.key(sha256));
      if (!opts.evenIfJustStored && at !== undefined && Date.now() - at < JUST_STORED_MS) return false;
      if (inUse()) return false;
      storedAt.delete(this.key(sha256));
      await rm(this.filePath(sha256), { force: true });
      await rm(this.thumbPath(sha256), { force: true });
      return true;
    });
  }

  async read(sha256: string, thumb = false): Promise<Buffer | null> {
    try {
      return await readFile(thumb ? this.thumbPath(sha256) : this.filePath(sha256));
    } catch {
      return null;
    }
  }
}
