// Photos people send of their own models (docs/community-catalog.md §6.9, decided 2026-12-19).
//
// Never manufacturer or catalog photos. A person sends a photo of a model they own, agreeing it is
// public domain (CC0). The catalog does not trust what arrives: every upload is decoded and
// re-encoded here, so all metadata (EXIF, GPS, camera serials) is gone whatever the sender did,
// and only the new copy is kept. Nothing shows publicly until staff approve it (trusted keys
// included). Files are named by the sha256 of the stored copy.

import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { audit, type CatalogDb, newId } from './db.ts';

/** The most one upload may be, in bytes. */
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
/** A small file can describe a huge picture that takes gigabytes to decode. */
export const MAX_INPUT_PIXELS = 100_000_000;
/** Pictures decoded at the same time; a decode of a large picture takes hundreds of megabytes. */
export const MAX_CONCURRENT_DECODES = 2;
export const DISPLAY_EDGE_PX = 1600;
export const THUMB_EDGE_PX = 400;
/** Photos shown on one product page (more can be approved; the newest ones past this wait). */
export const MAX_SHOWN_PER_PRODUCT = 3;
/** Pending plus approved photos one product can hold; more than this is refused. */
export const MAX_PER_PRODUCT = 6;
export const MAX_PER_KEY_PER_DAY = 20;
export const MAX_PENDING_PER_KEY = 50;
/** Total size of the photos folder after which new uploads are refused (a default; the host can set it). */
export const DEFAULT_MAX_STORE_BYTES = 10 * 1024 * 1024 * 1024;

export type PhotoStatus = 'pending' | 'approved' | 'rejected' | 'removed';

export type PhotoProblem =
  | 'not_found'
  | 'consent_needed'
  | 'send_id_needed'
  | 'not_a_photo'
  | 'too_large'
  | 'too_many_for_product'
  | 'too_many_today'
  | 'too_many_waiting'
  | 'already_sent'
  | 'send_id_reused'
  | 'busy'
  | 'store_full';

const MESSAGES: Record<PhotoProblem, string> = {
  not_found: 'No such product.',
  consent_needed: 'The sender must agree that the photo is their own and public domain (CC0).',
  send_id_needed: 'Send an X-Send-Id header, so a lost answer can be asked for again.',
  not_a_photo: 'That is not a JPEG, PNG or WebP picture the catalog can read.',
  too_large: 'That photo is too large to send.',
  too_many_for_product: 'This product already has as many photos as the catalog holds.',
  too_many_today: 'Too many photos today. Try again tomorrow.',
  too_many_waiting: 'Too many photos are waiting for review. Try again after some are decided.',
  already_sent: 'The catalog already has this photo.',
  send_id_reused: 'That send id was used for a different photo.',
  busy: 'The catalog is busy with other photos. Try again in a minute.',
  store_full: 'The catalog cannot take photos right now.',
};

export type UploadResult =
  | { ok: true; id: string; status: PhotoStatus; replayed: boolean }
  | { ok: false; code: PhotoProblem; message: string };

const refuse = (code: PhotoProblem): { ok: false; code: PhotoProblem; message: string } => ({
  ok: false,
  code,
  message: MESSAGES[code],
});

/** Which kind of picture the first bytes say it is (the sender's header is never believed). */
export function sniffPhoto(bytes: Uint8Array): 'jpeg' | 'png' | 'webp' | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') return 'png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  return null;
}

export interface CleanPhoto {
  display: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
  sha256: string;
}

/**
 * Decodes a picture and writes new copies: rotated upright, no metadata at all (sharp keeps none
 * unless asked), the long edge capped, WebP. Throws when it can't be read as a picture.
 */
export async function cleanPhoto(bytes: Uint8Array): Promise<CleanPhoto> {
  // The sender's picture is decoded once (the costly part, up to MAX_INPUT_PIXELS); the small copy
  // is made from the cleaned display copy.
  const display = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error', animated: false })
    .rotate()
    .resize(DISPLAY_EDGE_PX, DISPLAY_EDGE_PX, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer({ resolveWithObject: true });
  const thumb = await sharp(display.data)
    .resize(THUMB_EDGE_PX, THUMB_EDGE_PX, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 75 })
    .toBuffer();
  return {
    display: display.data,
    thumb,
    width: display.info.width,
    height: display.info.height,
    sha256: createHash('sha256').update(display.data).digest('hex'),
  };
}

// --- Where the files are --------------------------------------------------------------

export const photoPath = (dir: string, sha: string, thumb = false) =>
  join(dir, thumb ? 'thumbs' : 'full', sha.slice(0, 2), sha.slice(2, 4), `${sha}.webp`);

const SHA = /^[0-9a-f]{64}$/;
export const isSha = (s: string) => SHA.test(s);

function writeFile(path: string, data: Buffer): void {
  mkdirSync(join(path, '..'), { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, data);
    // Read back before it is put in place: a bad write fails the upload.
    if (!readFileSync(tmp).equals(data)) throw new Error('A photo was not written correctly.');
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Uploads allowed to wait for a decode slot; past this the catalog says it is busy. */
const MAX_WAITING_DECODES = 16;
let decoding = 0;
const waiting: (() => void)[] = [];
/** Runs at most MAX_CONCURRENT_DECODES decodes at once, the rest wait their turn; not ok when too many already wait. */
async function gated<T>(work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  if (decoding >= MAX_CONCURRENT_DECODES) {
    if (waiting.length >= MAX_WAITING_DECODES) return { ok: false };
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    decoding++;
  }
  // (a waiter is handed the slot of the one that finished, so `decoding` stays as it was)
  try {
    return { ok: true, value: await work() };
  } finally {
    const next = waiting.shift();
    if (next) next();
    else decoding--;
  }
}

/** The bytes of a stored copy, or null. */
export function readPhoto(dir: string, sha: string, thumb = false): Buffer | null {
  if (!isSha(sha)) return null;
  try {
    return readFileSync(photoPath(dir, sha, thumb));
  } catch {
    return null;
  }
}

/** What the photos folder holds, from the table (not from walking the disk). */
export function storeSize(db: CatalogDb): number {
  const row = db
    .prepare(
      "SELECT coalesce(sum(bytes + thumb_bytes), 0) AS n FROM product_photos WHERE status IN ('pending','approved')",
    )
    .get() as { n: number };
  return row.n;
}

// --- Sending --------------------------------------------------------------------------

export async function uploadPhoto(
  db: CatalogDb,
  dir: string,
  input: {
    keyId: string;
    productId: string;
    sendId: string;
    consent: boolean;
    bytes: Uint8Array;
    maxStoreBytes?: number;
    now?: number;
  },
): Promise<UploadResult> {
  const now = input.now ?? Date.now();
  if (!input.consent) return refuse('consent_needed');
  const sendId = input.sendId.trim();
  if (!sendId || sendId.length > 80) return refuse('send_id_needed');
  if (input.bytes.length > MAX_PHOTO_BYTES) return refuse('too_large');
  const product = db.prepare("SELECT id FROM products WHERE id = ? AND status = 'published'").get(input.productId) as
    | { id: string }
    | undefined;
  if (!product) return refuse('not_found');

  const replayed = replayOf(db, input.keyId, sendId, input.productId);
  if (replayed) return replayed;

  if (!sniffPhoto(input.bytes)) return refuse('not_a_photo');
  const early = limitsRefusal(db, input.keyId, input.productId, now, input.maxStoreBytes ?? DEFAULT_MAX_STORE_BYTES, 0);
  if (early) return early;

  let clean: CleanPhoto;
  try {
    const done = await gated(() => cleanPhoto(input.bytes));
    if (!done.ok) return refuse('busy');
    clean = done.value;
  } catch {
    return refuse('not_a_photo');
  }

  // Everything below runs without a pause (better-sqlite3 and the file writes are synchronous), so
  // two uploads that were decoding side by side can't both slip past a limit, a checksum or a send
  // id: the checks are made again here, right before the row and the files are put in place. If a
  // file can't be written the row goes with it, and a row that is refused leaves no file behind.
  const id = newId();
  const max = input.maxStoreBytes ?? DEFAULT_MAX_STORE_BYTES;
  return db.transaction((): UploadResult => {
    const again = replayOf(db, input.keyId, sendId, input.productId);
    if (again) return again;
    const stop = limitsRefusal(db, input.keyId, input.productId, now, max, clean.display.length + clean.thumb.length);
    if (stop) return stop;
    const same = db.prepare("SELECT 1 FROM product_photos WHERE sha256 = ? AND status <> 'rejected'").get(clean.sha256);
    if (same) return refuse('already_sent');
    const product = db.prepare("SELECT 1 FROM products WHERE id = ? AND status = 'published'").get(input.productId);
    if (!product) return refuse('not_found');
    db.prepare(
      `INSERT INTO product_photos (id, product_id, submitter_key_id, send_id, sha256, width, height, bytes, thumb_bytes, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    ).run(
      id,
      input.productId,
      input.keyId,
      sendId,
      clean.sha256,
      clean.width,
      clean.height,
      clean.display.length,
      clean.thumb.length,
      now,
    );
    try {
      writeFile(photoPath(dir, clean.sha256), clean.display);
      writeFile(photoPath(dir, clean.sha256, true), clean.thumb);
    } catch (err) {
      rmSync(photoPath(dir, clean.sha256), { force: true });
      rmSync(photoPath(dir, clean.sha256, true), { force: true });
      throw err; // rolls the row back
    }
    return { ok: true, id, status: 'pending', replayed: false };
  })();
}

/** The same send again (a lost answer) gets the same answer and changes nothing. */
function replayOf(db: CatalogDb, keyId: string, sendId: string, productId: string): UploadResult | null {
  const previous = db
    .prepare('SELECT id, product_id, status FROM product_photos WHERE submitter_key_id = ? AND send_id = ?')
    .get(keyId, sendId) as { id: string; product_id: string; status: PhotoStatus } | undefined;
  if (!previous) return null;
  if (previous.product_id !== productId) return refuse('send_id_reused');
  return { ok: true, id: previous.id, status: previous.status, replayed: true };
}

/** The limits on one key, one product and the folder; the refusal, or null. `incoming` is the new files' size. */
function limitsRefusal(
  db: CatalogDb,
  keyId: string,
  productId: string,
  now: number,
  maxStoreBytes: number,
  incoming: number,
): UploadResult | null {
  const day = db
    .prepare('SELECT count(*) AS n FROM product_photos WHERE submitter_key_id = ? AND created_at > ?')
    .get(keyId, now - 24 * 60 * 60_000) as { n: number };
  if (day.n >= MAX_PER_KEY_PER_DAY) return refuse('too_many_today');
  const waiting = db
    .prepare("SELECT count(*) AS n FROM product_photos WHERE submitter_key_id = ? AND status = 'pending'")
    .get(keyId) as { n: number };
  if (waiting.n >= MAX_PENDING_PER_KEY) return refuse('too_many_waiting');
  const held = db
    .prepare("SELECT count(*) AS n FROM product_photos WHERE product_id = ? AND status IN ('pending','approved')")
    .get(productId) as { n: number };
  if (held.n >= MAX_PER_PRODUCT) return refuse('too_many_for_product');
  const used = storeSize(db);
  if (used >= maxStoreBytes || used + incoming > maxStoreBytes) return refuse('store_full');
  return null;
}

export interface PhotoStatusAnswer {
  id: string;
  productId: string;
  status: PhotoStatus;
  note: string | null;
  /** Public addresses (relative), only once approved. */
  url: string | null;
}

export function photoStatus(db: CatalogDb, keyId: string, id: string): PhotoStatusAnswer | null {
  const row = db
    .prepare(
      'SELECT id, product_id, status, review_note, sha256 FROM product_photos WHERE id = ? AND submitter_key_id = ?',
    )
    .get(id, keyId) as
    | { id: string; product_id: string; status: PhotoStatus; review_note: string | null; sha256: string }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    productId: row.product_id,
    status: row.status,
    note: row.review_note,
    url: row.status === 'approved' ? `/photos/${row.sha256}.webp` : null,
  };
}

// --- Public ---------------------------------------------------------------------------

export interface PublicPhoto {
  id: string;
  sha256: string;
  width: number;
  height: number;
  approvedAt: number;
  /** Who to credit: a name only when the sender chose to be credited (§6.8), else null. */
  credit: string | null;
}

/** The photos a product page shows, oldest approval first. */
export function publicPhotos(db: CatalogDb, productId: string, limit = MAX_SHOWN_PER_PRODUCT): PublicPhoto[] {
  const rows = db
    .prepare(
      `SELECT f.id, f.sha256, f.width, f.height, f.approved_at,
              CASE WHEN k.credit_public_at IS NOT NULL AND k.blocked_at IS NULL AND k.name_hidden_at IS NULL
                   THEN k.display_name END AS credit
         FROM product_photos f JOIN submitter_keys k ON k.id = f.submitter_key_id
        WHERE f.product_id = ? AND f.status = 'approved'
        ORDER BY f.approved_at, f.id LIMIT ?`,
    )
    .all(productId, limit) as {
    id: string;
    sha256: string;
    width: number;
    height: number;
    approved_at: number;
    credit: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    sha256: r.sha256,
    width: r.width,
    height: r.height,
    approvedAt: r.approved_at,
    credit: r.credit,
  }));
}

/** Whether a stored file is approved (so the public address may serve it). */
export function isPublicPhoto(db: CatalogDb, sha: string): boolean {
  return !!db.prepare("SELECT 1 FROM product_photos WHERE sha256 = ? AND status = 'approved'").get(sha);
}

// --- Review ---------------------------------------------------------------------------

export interface QueuedPhoto {
  id: string;
  productId: string;
  productName: string;
  catalogNumber: string;
  manufacturerKey: string;
  sha256: string;
  width: number;
  height: number;
  status: PhotoStatus;
  senderName: string;
  createdAt: number;
}

export function pendingPhotoCount(db: CatalogDb): { pending: number; oldestAt: number | null } {
  const row = db
    .prepare("SELECT count(*) AS n, min(created_at) AS oldest FROM product_photos WHERE status = 'pending'")
    .get() as { n: number; oldest: number | null };
  return { pending: row.n, oldestAt: row.oldest };
}

export function photoQueue(db: CatalogDb, status: 'pending' | 'approved', limit = 100, offset = 0): QueuedPhoto[] {
  const rows = db
    .prepare(
      `SELECT f.id, f.product_id, p.name, p.catalog_number, p.manufacturer_key, f.sha256, f.width, f.height, f.status,
              k.display_name, f.created_at
         FROM product_photos f
         JOIN products p ON p.id = f.product_id
         JOIN submitter_keys k ON k.id = f.submitter_key_id
        WHERE f.status = ?
        ORDER BY ${status === 'pending' ? 'f.created_at, f.id' : 'f.approved_at DESC, f.id'} LIMIT ? OFFSET ?`,
    )
    .all(status, limit, offset) as {
    id: string;
    product_id: string;
    name: string;
    catalog_number: string;
    manufacturer_key: string;
    sha256: string;
    width: number;
    height: number;
    status: PhotoStatus;
    display_name: string;
    created_at: number;
  }[];
  return rows.map((r) => ({
    id: r.id,
    productId: r.product_id,
    productName: r.name,
    catalogNumber: r.catalog_number,
    manufacturerKey: r.manufacturer_key,
    sha256: r.sha256,
    width: r.width,
    height: r.height,
    status: r.status,
    senderName: r.display_name,
    createdAt: r.created_at,
  }));
}

export type DecisionResult = { ok: true } | { ok: false; message: string };

/** Approve or reject a waiting photo, or remove an approved one (any time; the file stays on disk so it can't be re-sent). */
export function decidePhoto(
  db: CatalogDb,
  dir: string,
  id: string,
  action: 'approve' | 'reject' | 'remove',
  actor: string,
  note: string,
  now = Date.now(),
): DecisionResult {
  const row = db.prepare('SELECT status, product_id, sha256 FROM product_photos WHERE id = ?').get(id) as
    | { status: PhotoStatus; product_id: string; sha256: string }
    | undefined;
  if (!row) return { ok: false, message: 'No such photo.' };
  const trimmed = note.trim().slice(0, 500) || null;
  if (action === 'remove') {
    if (row.status !== 'approved') return { ok: false, message: 'Only an approved photo can be removed.' };
    db.prepare(
      "UPDATE product_photos SET status = 'removed', removed_at = ?, review_note = ?, reviewed_by = ? WHERE id = ?",
    ).run(now, trimmed, actor, id);
  } else {
    if (row.status !== 'pending') return { ok: false, message: 'That photo was already decided.' };
    if (action === 'approve') {
      const product = db.prepare("SELECT 1 FROM products WHERE id = ? AND status = 'published'").get(row.product_id);
      if (!product) return { ok: false, message: 'The product is no longer published.' };
      db.prepare(
        "UPDATE product_photos SET status = 'approved', approved_at = ?, reviewed_at = ?, reviewed_by = ?, review_note = ? WHERE id = ?",
      ).run(now, now, actor, trimmed, id);
    } else {
      db.prepare(
        "UPDATE product_photos SET status = 'rejected', reviewed_at = ?, reviewed_by = ?, review_note = ? WHERE id = ?",
      ).run(now, actor, trimmed, id);
    }
  }
  // A removed or rejected photo's files are deleted; its row (and checksum) stays, so a removed
  // photo can't be sent again.
  if (action !== 'approve') {
    rmSync(photoPath(dir, row.sha256), { force: true });
    rmSync(photoPath(dir, row.sha256, true), { force: true });
  }
  audit(db, {
    actor,
    action: `photo_${action}`,
    targetType: 'product_photo',
    targetId: id,
    detail: { productId: row.product_id, note: trimmed },
  });
  return { ok: true };
}

/** The size of a file on disk (for the dashboard), 0 when it is missing. */
export function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}
