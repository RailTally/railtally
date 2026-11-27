// The offline copy on this device (roadmap 3.2, decided 2026-11-27). "Prepare for show"
// downloads the collection's show snapshot (owned, preordered, wishlist) and, if chosen,
// each item's photo thumbnail, into IndexedDB. It refreshes itself quietly once a day while
// the app is open online, with the same photo choice. Show mode (3.3) reads it back.
//
// Stores: `copies` (one per collection: the snapshot + when, photos yes/no, sizes) and
// `photos` (thumbnail blobs keyed "collectionId:attachmentId").

import { api, inCollection } from './api.ts';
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
  photoId: string | null;
  barcodes: string[];
}

export interface ShowSnapshot {
  collectionId: string;
  collectionName: string;
  currency: string;
  generatedAt: number;
  items: ShowItem[];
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
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('copies')) db.createObjectStore('copies', { keyPath: 'collectionId' });
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos');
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
  name: 'copies' | 'photos',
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
        const res = await fetch(inCollection(collectionId, `/attachments/${id}/file?thumb=1`), {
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

export function formatBytes(n: number): string {
  if (n < 1_000_000) return `${Math.max(1, Math.round(n / 1000))} KB`;
  return `${(n / 1_000_000).toFixed(1)} MB`;
}
