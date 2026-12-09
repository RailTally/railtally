// Content-addressed file storage under the attachments folder:
//
//   attachments/ab/cd/abcd…            the stored file (cleaned photo, or the PDF)
//   attachments/thumbs/ab/cd/abcd….webp its thumbnail
//
// Writes go to a temporary file first, are read back and compared, and are renamed into place,
// so a crash or a bad disk never leaves a half-written or wrong file under a real name. Same
// bytes → same path → stored once.
//
// One file can be shared by several collections, and an upload stores its bytes a moment before
// it records them in the database. So `put` holds the file until the caller says it's recorded
// (or gave up), and a file is deleted only when, checked under a lock for that file, nobody
// holds it and nothing in the database uses it. A deletion that meets a hold is done when the
// hold ends; one that never got its chance (a restart) is done by the sweep at start-up (Codex
// adversarial review 2026-12-09, batch 2).

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Per file (across every FileStore on the same folder): queued work, holds, and a deletion waiting for them. */
const queues = new Map<string, Promise<unknown>>();
const holds = new Map<string, number>();
const waiting = new Map<string, { store: FileStore; sha256: string; inUse: () => boolean }>();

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

const SHA = /^[0-9a-f]{64}$/;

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
      // Never hides the error that got us here; a leftover temporary file is harmless.
      await rm(temp, { force: true }).catch(() => undefined);
    }
  }

  /**
   * Holds these files: none of them is deleted until the returned function is called (call it
   * once the database records them, or the work gave up; calling it again does nothing).
   */
  hold(sha256s: Iterable<string>): () => void {
    const keys = [...new Set([...sha256s].map((sha) => this.key(sha)))];
    for (const k of keys) holds.set(k, (holds.get(k) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const k of keys) {
        const left = (holds.get(k) ?? 1) - 1;
        if (left > 0) {
          holds.set(k, left);
          continue;
        }
        holds.delete(k);
        const w = waiting.get(k);
        if (w) {
          waiting.delete(k);
          void w.store.removeUnused(w.sha256, w.inUse).catch(() => false);
        }
      }
    };
  }

  /**
   * Stores a file (and its thumbnail), holding it until the returned function is called: call it
   * once the database records the file, or the work gave up (`try { ... } finally { release() }`).
   */
  async put(sha256: string, bytes: Uint8Array, thumbnail: Uint8Array | null): Promise<() => void> {
    const release = this.hold([sha256]);
    try {
      await exclusive(this.key(sha256), async () => {
        await this.writeOnce(this.filePath(sha256), bytes);
        if (thumbnail) await this.writeOnce(this.thumbPath(sha256), thumbnail);
      });
    } catch (err) {
      release();
      throw err;
    }
    return release;
  }

  /** Stores a file, then runs `record` (which writes its database row) while still holding it. */
  async putAndRecord<T>(
    sha256: string,
    bytes: Uint8Array,
    thumbnail: Uint8Array | null,
    record: () => T | Promise<T>,
  ): Promise<T> {
    const release = await this.put(sha256, bytes, thumbnail);
    try {
      return await record();
    } finally {
      release();
    }
  }

  /** Stores a thumbnail for a file already in place (made again after a recovery). */
  async putThumbnail(sha256: string, thumbnail: Uint8Array): Promise<void> {
    await exclusive(this.key(sha256), () => this.writeOnce(this.thumbPath(sha256), thumbnail));
  }

  /**
   * Deletes a file and its thumbnail if, checked under the file's lock, nobody holds it and
   * `inUse()` says nothing refers to it. A held file is deleted when its last hold ends (checked
   * again then). Returns whether it was deleted now. Missing files are fine.
   */
  async removeUnused(sha256: string, inUse: () => boolean): Promise<boolean> {
    this.check(sha256);
    const key = this.key(sha256);
    return exclusive(key, async () => {
      if ((holds.get(key) ?? 0) > 0) {
        waiting.set(key, { store: this, sha256, inUse });
        return false;
      }
      if (inUse()) return false;
      // The thumbnail first: if RailTally stops in between, the photo is still there for the
      // start-up sweep to find and finish.
      await rm(this.thumbPath(sha256), { force: true });
      await rm(this.filePath(sha256), { force: true });
      return true;
    });
  }

  /** Resolves once nothing is running or queued on this file (tests wait on a deletion with it). */
  async idle(sha256: string): Promise<void> {
    for (let q = queues.get(this.key(sha256)); q; q = queues.get(this.key(sha256))) await q;
  }

  /**
   * Deletes every stored file nothing uses (and nobody holds): run at start-up, so a deletion a
   * restart interrupted, or one that waited on a hold, is never left behind. Returns how many.
   */
  async removeOrphans(inUse: (sha256: string) => boolean): Promise<number> {
    let removed = 0;
    const dirs = async (dir: string) =>
      (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(
        (d) => d.isDirectory() && /^[0-9a-f]{2}$/.test(d.name),
      );
    // Photos, and thumbnails whose photo is gone (an older version deleted the photo first).
    for (const [base, suffix] of [
      [this.root, ''],
      [path.join(this.root, 'thumbs'), '.webp'],
    ] as const) {
      for (const a of await dirs(base)) {
        for (const b of await dirs(path.join(base, a.name))) {
          const names = await readdir(path.join(base, a.name, b.name)).catch(() => [] as string[]);
          for (const name of names) {
            const sha = suffix ? name.slice(0, -suffix.length) : name;
            if (!name.endsWith(suffix) || !SHA.test(sha) || !sha.startsWith(a.name + b.name)) continue;
            if (await this.removeUnused(sha, () => inUse(sha))) removed++;
          }
        }
      }
    }
    return removed;
  }

  async read(sha256: string, thumb = false): Promise<Buffer | null> {
    try {
      return await readFile(thumb ? this.thumbPath(sha256) : this.filePath(sha256));
    } catch {
      return null;
    }
  }
}
