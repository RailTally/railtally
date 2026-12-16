// The offline copy on this device (roadmap 3.2, decided 2026-11-27). "Prepare for show"
// downloads the collection's show snapshot (owned, preordered, wishlist) and, if chosen,
// each item's photo thumbnail, into IndexedDB. It refreshes itself quietly once a day while
// the app is open online, with the same photo choice. Show mode (3.3) reads it back.
//
// Stores: `copies` (one per collection: the snapshot + when, photos yes/no, sizes),
// `photos` (thumbnail blobs keyed "collectionId:attachmentId") and `outbox` (purchases
// added in show mode, waiting to be sent: roadmap 3.4).
//
// Signing out deletes all of it from the device (L2 review A4): someone else may use this
// browser next. Each outbox entry also records who added it, and only that person's sign-in
// sends it.

import i18n from '../i18n/index.ts';
import { api, DEFAULT_TIMEOUT_MS, inCollection, LONG_TIMEOUT_MS, timeoutSignal } from './api.ts';
import type { CollectionPrefixRule } from './barcode-guess.ts';
import type { Category } from './queries.ts';

export interface ShowItem {
  id: string;
  status: 'owned' | 'preordered' | 'wishlist';
  category: Category;
  isSet: boolean;
  partOfSetId: string | null;
  name: string;
  nameNorm: string;
  manufacturer: string | null;
  catalogNumber: string | null;
  catalogNumberNorm: string | null;
  scale: string | null;
  road: string | null;
  reportingMark: string | null;
  roadNumber: string | null;
  roadNumberNorm: string | null;
  etaOn: string | null;
  etaPrecision: string | null;
  wishlistMaxPriceMinor: number | null;
  wishlistCurrency: string | null;
  wishlistPriority: number | null;
  /** For sale (FS3). Missing in a copy saved before 0.9.1, so optional. */
  forSale?: boolean;
  askingPriceMinor?: number | null;
  askingCurrency?: string | null;
  saleNote?: string | null;
  photoId: string | null;
  barcodes: string[];
  /** Typed in show mode today and not synced into the copy yet (3.4). */
  boughtToday?: boolean;
}

export interface ShowSnapshot {
  collectionId: string;
  collectionName: string;
  currency: string;
  generatedAt: number;
  items: ShowItem[];
  /** Barcode prefix rules (2026-12-16); missing from copies made before then. */
  barcodePrefixes?: CollectionPrefixRule[];
}

export interface OfflineCopy {
  collectionId: string;
  snapshot: ShowSnapshot;
  preparedAt: number;
  withPhotos: boolean;
  photoCount: number;
  /** Rough size on the device: the snapshot JSON plus the photos. */
  bytes: number;
}

const DB_NAME = 'railtally-offline';
const DAY = 24 * 60 * 60 * 1000;
/** Used to estimate the download before it happens. */
export const TYPICAL_THUMB_BYTES = 20_000;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('copies')) db.createObjectStore('copies', { keyPath: 'collectionId' });
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos');
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'clientOpId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(
  name: 'copies' | 'photos' | 'outbox',
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await fn(db.transaction(name, mode).objectStore(name));
  } finally {
    db.close();
  }
}

export function getOfflineCopy(collectionId: string): Promise<OfflineCopy | undefined> {
  return withStore('copies', 'readonly', (s) => done(s.get(collectionId) as IDBRequest<OfflineCopy | undefined>));
}

export async function getOfflinePhoto(collectionId: string, attachmentId: string): Promise<Blob | undefined> {
  return withStore('photos', 'readonly', (s) => done(s.get(`${collectionId}:${attachmentId}`) as IDBRequest<Blob>));
}

async function photoKeys(collectionId: string): Promise<string[]> {
  const range = IDBKeyRange.bound(`${collectionId}:`, `${collectionId}:￿`);
  return withStore('photos', 'readonly', (s) => done(s.getAllKeys(range) as IDBRequest<string[]>));
}

export function fetchShowSnapshot(collectionId: string): Promise<ShowSnapshot> {
  return api<ShowSnapshot>(inCollection(collectionId, '/show-snapshot'));
}

/**
 * Downloads (or refreshes) the offline copy. Photos already on the device are kept, new
 * ones fetched, ones no longer needed removed. `snapshot` can be passed when the caller
 * already fetched it (the Prepare dialog does, to show counts first).
 */
export async function prepareForShow(
  collectionId: string,
  opts: { withPhotos: boolean; snapshot?: ShowSnapshot; onProgress?: (done: number, total: number) => void },
): Promise<OfflineCopy> {
  const snapshot = opts.snapshot ?? (await fetchShowSnapshot(collectionId));
  // Ask the browser not to clear this when space runs low (best effort).
  await navigator.storage?.persist?.().catch(() => false);

  const wanted = opts.withPhotos
    ? [...new Set(snapshot.items.map((i) => i.photoId).filter((x): x is string => !!x))]
    : [];
  const have = new Set(await photoKeys(collectionId));
  const keyOf = (id: string) => `${collectionId}:${id}`;
  const missing = wanted.filter((id) => !have.has(keyOf(id)));
  let bytes = 0;
  let fetched = 0;
  opts.onProgress?.(0, missing.length);
  // A few at a time: quick on Wi-Fi, gentle on the server.
  const queue = [...missing];
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      try {
        const res = await fetch(inCollection(collectionId, `/attachments/${id}/file?c=2&thumb=1`), {
          credentials: 'include',
        });
        if (res.ok) {
          const blob = await res.blob();
          await withStore('photos', 'readwrite', (s) => done(s.put(blob, keyOf(id))));
        }
      } catch {
        // A photo that fails just isn't offline; the rest carry on.
      }
      fetched++;
      opts.onProgress?.(fetched, missing.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);

  // Drop photos this copy no longer uses.
  const keep = new Set(wanted.map(keyOf));
  const stale = [...have].filter((k) => !keep.has(k));
  if (stale.length) {
    await withStore('photos', 'readwrite', async (s) => {
      for (const k of stale) await done(s.delete(k));
    });
  }
  const stored = await photoKeys(collectionId);
  for (const k of stored) {
    const blob = await withStore('photos', 'readonly', (s) => done(s.get(k) as IDBRequest<Blob | undefined>));
    bytes += blob?.size ?? 0;
  }

  const copy: OfflineCopy = {
    collectionId,
    snapshot,
    preparedAt: Date.now(),
    withPhotos: opts.withPhotos,
    photoCount: stored.length,
    bytes: bytes + new Blob([JSON.stringify(snapshot)]).size,
  };
  await withStore('copies', 'readwrite', (s) => done(s.put(copy)));
  return copy;
}

/** Removes this collection's offline copy and its photos from the device. */
export async function removeOfflineCopy(collectionId: string): Promise<void> {
  const keys = await photoKeys(collectionId);
  await withStore('photos', 'readwrite', async (s) => {
    for (const k of keys) await done(s.delete(k));
  });
  await withStore('copies', 'readwrite', (s) => done(s.delete(collectionId)));
}

/** Refreshes an existing copy when it's more than a day old and the device is online. */
export async function refreshIfStale(collectionId: string): Promise<OfflineCopy | null> {
  if (!navigator.onLine) return null;
  const copy = await getOfflineCopy(collectionId);
  if (!copy || Date.now() - copy.preparedAt < DAY) return null;
  return prepareForShow(collectionId, { withPhotos: copy.withPhotos });
}

/** "340 kB", "1.2 MB" in the reader's own number format. */
export function formatBytes(n: number): string {
  const [value, unit] = n < 1_000_000 ? [Math.max(1, Math.round(n / 1000)), 'kilobyte'] : [n / 1_000_000, 'megabyte'];
  return new Intl.NumberFormat(undefined, { style: 'unit', unit, maximumFractionDigits: 1 }).format(value);
}

// --- Outbox (roadmap 3.4) ---------------------------------------------------------

export interface QuickAddData {
  category?: Category | null;
  name?: string | null;
  maker?: string | null;
  catalogNumber?: string | null;
  roadName?: string | null;
  roadNumber?: string | null;
  price?: { amountMinor: number; currency: string } | null;
  seller?: string | null;
  boughtOn?: string | null;
  /** Scanned off the box; confirmed at home (cases get swapped). */
  barcode?: string | null;
}

/** Several items bought together; one price for all (split evenly by the server) or each its own. */
export interface QuickAddLotData {
  items: Omit<QuickAddData, 'seller' | 'boughtOn'>[];
  totalPrice?: { amountMinor: number; currency: string } | null;
  seller?: string | null;
  boughtOn?: string | null;
}

export interface WishlistBoughtData {
  itemId: string;
  price?: { amountMinor: number; currency: string } | null;
  seller?: string | null;
  boughtOn?: string | null;
}

export type OutboxEntry = {
  clientOpId: string;
  collectionId: string;
  /** Who added it; only they send it. Missing on entries made before 0.5.1. */
  userId?: string | null;
  createdAt: number;
  /** The server's clock when it had the item (its reply); older entries don't have it. */
  serverAt?: number;
  /** waiting: not sent yet; photo: sent, photo still to upload; synced: done. */
  state: 'waiting' | 'photo' | 'synced';
  itemId?: string | null;
  /** Every item the op made (a lot). */
  itemIds?: string[];
  error?: string | null;
  photo?: Blob | null;
  /** For lists: what the person typed or the wishlist item's name. */
  label: string;
  /**
   * Cleared from the purchases list, but kept for show search until the device copy has its
   * items, so a second copy still warns (pre-beta review 2026-12-10).
   */
  hidden?: boolean;
} & (
  | { kind: 'quick_add'; data: QuickAddData }
  | { kind: 'quick_add_lot'; data: QuickAddLotData }
  | { kind: 'wishlist_bought'; data: WishlistBoughtData }
);

const allOutbox = () => withStore('outbox', 'readonly', (s) => done(s.getAll() as IDBRequest<OutboxEntry[]>));

/** This person's purchases for this collection, oldest first. */
export async function listOutbox(collectionId: string, userId: string | null): Promise<OutboxEntry[]> {
  return (await allOutbox())
    .filter((e) => e.collectionId === collectionId && (!e.userId || e.userId === userId))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Purchases on this device not sent yet, anyone's, any collection (asked before signing out). */
export async function unsentCount(): Promise<number> {
  return (await allOutbox()).filter((e) => e.state !== 'synced').length;
}

/** Deletes the offline copies, their photos and the outbox from this device (on sign-out). */
export function clearOfflineData(): Promise<void> {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    // Another tab still has it open: it's deleted once that tab lets go.
    req.onblocked = () => resolve();
  });
}

function putEntry(entry: OutboxEntry): Promise<unknown> {
  return withStore('outbox', 'readwrite', (s) => done(s.put(entry)));
}

export function addToOutbox(entry: OutboxEntry): Promise<unknown> {
  return putEntry(entry);
}

/** The items an entry made (none before it synced). */
export function entryItemIds(e: OutboxEntry): string[] {
  return e.itemIds ?? (e.itemId ? [e.itemId] : []);
}

/** What a sent purchase is checked against: the device copy's item ids and when it was made. */
export type DeviceCopy = { ids: ReadonlySet<string>; generatedAt: number | null };

/**
 * Whether the device copy has caught up with this sent entry: it lists everything the entry
 * made, or it was made after the server had them and still doesn't (approved and sold, or
 * discarded at home: show purchases waiting for approval are in the copy, so it isn't missing
 * because it's a draft; Codex review of the W7 fix).
 */
export function inDeviceCopy(e: OutboxEntry, copy: DeviceCopy): boolean {
  if (entryItemIds(e).every((id) => copy.ids.has(id))) return true;
  // Both times are the server's. An entry sent before servers said when waits for its items.
  return e.serverAt !== undefined && copy.generatedAt !== null && copy.generatedAt > e.serverAt;
}

/**
 * Takes the sent purchases off the list (it's just a receipt). One whose items the device copy
 * doesn't have yet is only hidden: it stays in show search until a refreshed copy has them.
 */
export async function clearSynced(collectionId: string, userId: string | null, inCopy: DeviceCopy): Promise<void> {
  const synced = (await listOutbox(collectionId, userId)).filter((e) => e.state === 'synced');
  await withStore('outbox', 'readwrite', async (s) => {
    for (const e of synced) {
      // One sent before servers said when (no serverAt) could never be settled: it goes, as before.
      if (inDeviceCopy(e, inCopy) || e.serverAt === undefined) await done(s.delete(e.clientOpId));
      else if (!e.hidden) await done(s.put({ ...e, hidden: true }));
    }
  });
}

/** Deletes hidden purchases the device copy now has. Returns how many went. */
export async function pruneCleared(collectionId: string, userId: string | null, inCopy: DeviceCopy): Promise<number> {
  const gone = (await listOutbox(collectionId, userId)).filter(
    (e) => e.hidden && e.state === 'synced' && inDeviceCopy(e, inCopy),
  );
  if (gone.length === 0) return 0;
  await withStore('outbox', 'readwrite', async (s) => {
    for (const e of gone) await done(s.delete(e.clientOpId));
  });
  return gone.length;
}

/** One send at a time per collection. */
const syncing = new Map<string, Promise<{ sent: number; failed: number }>>();

/**
 * Sends what's waiting, oldest first: the op (a retry returns the same item, so nothing is
 * doubled), then its photo. Stops at the first network failure; a refusal from the server
 * is kept on the entry so it can be shown.
 */
export function syncOutbox(collectionId: string, userId: string | null): Promise<{ sent: number; failed: number }> {
  const running = syncing.get(collectionId);
  if (running) return running;
  const run = (async () => {
    let sent = 0;
    let failed = 0;
    try {
      for (const entry of await listOutbox(collectionId, userId)) {
        if (entry.state === 'synced') continue;
        try {
          if (entry.state === 'waiting') {
            const res = await fetch(inCollection(collectionId, '/client-ops'), {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ clientOpId: entry.clientOpId, kind: entry.kind, data: entry.data }),
              // A stalled request mustn't hold up the queue for good; the entry stays queued and
              // its clientOpId makes the retry safe.
              signal: timeoutSignal(DEFAULT_TIMEOUT_MS),
            });
            // A saved purchase whose reply was cut off (or timed out) stays waiting: replaying its
            // clientOpId returns the same item ids, so its photo still gets uploaded.
            const body = (await res.json().catch((err: unknown) => {
              if (res.ok) throw err;
              return {};
            })) as {
              itemId?: string;
              itemIds?: string[];
              serverAt?: number;
              message?: string;
            };
            if (!res.ok) {
              entry.error = body.message ?? i18n.t('show:outbox.refused', { status: res.status });
              await putEntry(entry);
              failed++;
              if (res.status === 401 || res.status === 403) break; // signed out: try later
              continue;
            }
            entry.itemId = body.itemId ?? null;
            entry.itemIds = body.itemIds ?? (body.itemId ? [body.itemId] : []);
            if (typeof body.serverAt === 'number') entry.serverAt = body.serverAt;
            entry.error = null;
            entry.state = entry.photo && entry.itemId ? 'photo' : 'synced';
            await putEntry(entry);
          }
          if (entry.state === 'photo' && entry.photo && entry.itemId) {
            // The same photo on every item of a lot. A retry is harmless: the same bytes on
            // the same item never link twice.
            let photoFailed = false;
            for (const target of entry.itemIds?.length ? entry.itemIds : [entry.itemId]) {
              const form = new FormData();
              form.set('file', new File([entry.photo], 'show-photo.jpg', { type: entry.photo.type || 'image/jpeg' }));
              form.set('target', 'item');
              form.set('targetId', target);
              const res = await fetch(inCollection(collectionId, '/attachments'), {
                method: 'POST',
                credentials: 'same-origin',
                body: form,
                signal: timeoutSignal(LONG_TIMEOUT_MS),
              });
              if (!res.ok) photoFailed = true;
            }
            if (photoFailed) {
              entry.error = i18n.t('show:outbox.photoFailed');
              await putEntry(entry);
              failed++;
              continue;
            }
            entry.state = 'synced';
            entry.photo = null; // uploaded: free the space on the phone
            entry.error = null;
            await putEntry(entry);
          }
          sent++;
        } catch {
          failed++;
          break; // no connection: the rest waits for the next try
        }
      }
    } finally {
      syncing.delete(collectionId);
    }
    return { sent, failed };
  })();
  syncing.set(collectionId, run);
  return run;
}
