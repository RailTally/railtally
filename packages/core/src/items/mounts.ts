// Loads riding on cars (§13 2026-12-11): a lumber load bought for a centerbeam flat, a
// container on a well car, a loose decoder in a locomotive. The link is the load's
// `mounted_on_item_id`; it's set and cleared with updateItem, whose checkMount holds the rules.
// This module reads it for the item page: what an item rides on, what it carries, and which
// items could be linked.

import type { Db } from '@railtally/db';
import { items } from '@railtally/db/schema';
import { CATEGORIES, GONE_STATUSES } from '@railtally/shared';
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { hasEquipmentDetails } from './schemas.ts';
import {
  carriedItemIds,
  getItem,
  type ItemRow,
  isLoadKind,
  itemCarTypeId,
  itemCarTypeIds,
  loadCarTypeIds,
} from './service.ts';
import { type ItemSummary, summarizeItems } from './summaries.ts';

type Category = (typeof CATEGORIES)[number];

/** An item as the item page lists it here: its summary, version (for the change) and trash state. */
export interface MountSummary extends ItemSummary {
  version: number;
  inTrash: boolean;
}

export interface ItemMounts {
  /** The car this item rides on (it may be in the trash or gone from the collection). */
  ridesOn: MountSummary | null;
  /** Live items riding on this one. */
  carrying: MountSummary[];
  /** Whether this item can ride on a car at all (not a locomotive or an ordinary car; §13 2026-12-19). */
  canBeLoad: boolean;
}

/** What can carry a load: anything with car/engine details. */
const HOSTS: readonly Category[] = CATEGORIES.filter(hasEquipmentDetails);
/** Categories that can be loads: loads (accessories), containers and trailers (rolling stock, by car type), road vehicles, loose decoders. */
const LOADS: readonly Category[] = ['accessory', 'rolling_stock', 'vehicle', 'electronics'];
const GONE: readonly string[] = GONE_STATUSES;
const MAX_CANDIDATES = 1000;

function summaries(db: Db, collectionId: string, rows: ItemRow[]): MountSummary[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return summarizeItems(db, collectionId, rows).map((s) => {
    const row = byId.get(s.id) as ItemRow;
    return { ...s, version: row.version, inTrash: row.deletedAt !== null };
  });
}

const byName = (a: MountSummary, b: MountSummary) =>
  (a.displayName ?? '').localeCompare(b.displayName ?? '') || (a.roadNumber ?? '').localeCompare(b.roadNumber ?? '');

export function getItemMounts(db: Db, collectionId: string, itemId: string): ItemMounts {
  const item = getItem(db, collectionId, itemId);
  const host = item.mountedOnItemId
    ? db
        .select()
        .from(items)
        .where(and(eq(items.id, item.mountedOnItemId), eq(items.collectionId, collectionId)))
        .get()
    : undefined;
  const carriedIds = carriedItemIds(db, collectionId, itemId);
  const carried = carriedIds.length ? db.select().from(items).where(inArray(items.id, carriedIds)).all() : [];
  return {
    ridesOn: host ? (summaries(db, collectionId, [host])[0] ?? null) : null,
    carrying: summaries(db, collectionId, carried).sort(byName),
    canBeLoad: isLoadKind(db, item.category, itemCarTypeId(db, item.id)),
  };
}

/**
 * Items that could be linked to this one, following updateItem's rules so nothing offered is
 * refused: `cars` it could ride on, or `loads` that could ride on it. Live, still in the
 * collection, not sets, one level only.
 */
export function mountCandidates(db: Db, collectionId: string, itemId: string, side: 'cars' | 'loads'): MountSummary[] {
  const item = getItem(db, collectionId, itemId);
  const usable = item.deletedAt === null && item.role !== 'pack' && !GONE.includes(item.status);
  if (!usable) return [];
  const carries = carriedItemIds(db, collectionId, itemId).length > 0;
  if (side === 'cars' && (carries || !isLoadKind(db, item.category, itemCarTypeId(db, item.id)))) return [];
  if (side === 'loads' && (!HOSTS.includes(item.category) || item.mountedOnItemId)) return [];

  const allRows = db
    .select()
    .from(items)
    .where(
      and(
        eq(items.collectionId, collectionId),
        ne(items.id, itemId),
        isNull(items.deletedAt),
        eq(items.role, 'normal'),
        isNull(items.mountedOnItemId),
        inArray(items.category, side === 'cars' ? [...HOSTS] : [...LOADS]),
      ),
    )
    .orderBy(asc(items.createdAt))
    .all()
    .filter((r) => !GONE.includes(r.status));
  // Rolling stock is a load only when it's a container or a trailer (looked up in bulk).
  const rows = side === 'cars' ? allRows : onlyLoadKinds(db, allRows);
  // A load must carry nothing itself (one level only).
  const hosting = new Set(
    rows.length
      ? db
          .select({ on: items.mountedOnItemId })
          .from(items)
          .where(
            and(
              eq(items.collectionId, collectionId),
              isNull(items.deletedAt),
              inArray(
                items.mountedOnItemId,
                rows.map((r) => r.id),
              ),
            ),
          )
          .all()
          .map((r) => r.on)
      : [],
  );
  const picked = side === 'loads' ? rows.filter((r) => !hosting.has(r.id)) : rows;
  return summaries(db, collectionId, picked.slice(0, MAX_CANDIDATES)).sort(byName);
}

function onlyLoadKinds(db: Db, rows: ItemRow[]): ItemRow[] {
  const stockIds = rows.filter((r) => r.category === 'rolling_stock').map((r) => r.id);
  if (stockIds.length === 0) return rows;
  const carTypes = itemCarTypeIds(db, stockIds);
  const loadTypes = loadCarTypeIds(db);
  return rows.filter((r) => isLoadKind(db, r.category, carTypes.get(r.id), loadTypes));
}

/**
 * Live loads riding on these items (or on the items in these sets) that aren't among them:
 * what a move or give-away offers to take along (§13 2026-12-11).
 */
export function loadsLeftBehind(db: Db, collectionId: string, itemIds: string[]): MountSummary[] {
  return summaries(db, collectionId, loadRowsLeftBehind(db, collectionId, itemIds)).sort(byName);
}

/** Just the ids of loadsLeftBehind: for comparing, without building summaries. */
export function loadIdsLeftBehind(db: Db, collectionId: string, itemIds: string[]): string[] {
  return loadRowsLeftBehind(db, collectionId, itemIds).map((r) => r.id);
}

function loadRowsLeftBehind(db: Db, collectionId: string, itemIds: string[]): ItemRow[] {
  if (itemIds.length === 0) return [];
  const setItems = db
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.collectionId, collectionId), inArray(items.partOfItemId, itemIds), isNull(items.deletedAt)))
    .all()
    .map((r) => r.id);
  const hosts = [...new Set([...itemIds, ...setItems])];
  return db
    .select()
    .from(items)
    .where(and(eq(items.collectionId, collectionId), inArray(items.mountedOnItemId, hosts), isNull(items.deletedAt)))
    .all()
    .filter((r) => !hosts.includes(r.id) && !(r.partOfItemId && hosts.includes(r.partOfItemId)));
}

/**
 * The loads that a status change of these items would take along: riding on them (or on the
 * items in these sets that move with their set), not among them, and in `status` (the cars'
 * status now), as changeItemStatus moves them. A set's item moves with it only when it's in
 * the set's status (a car sold on its own stays sold), so a load on such an item stays too.
 * The Sell dialog names them (§13 2026-12-11).
 */
export function loadsGoingAlong(db: Db, collectionId: string, itemIds: string[], status: string): MountSummary[] {
  if (itemIds.length === 0) return [];
  const tops = db
    .select({ id: items.id, status: items.status })
    .from(items)
    .where(and(eq(items.collectionId, collectionId), inArray(items.id, itemIds)))
    .all();
  const statusOf = new Map(tops.map((r) => [r.id, r.status]));
  const following = db
    .select({ id: items.id, status: items.status, partOfItemId: items.partOfItemId })
    .from(items)
    .where(and(eq(items.collectionId, collectionId), inArray(items.partOfItemId, itemIds), isNull(items.deletedAt)))
    .all()
    .filter((r) => r.partOfItemId !== null && r.status === statusOf.get(r.partOfItemId))
    .map((r) => r.id);
  const hosts = [...new Set([...itemIds, ...following])];
  const rows = db
    .select()
    .from(items)
    .where(and(eq(items.collectionId, collectionId), inArray(items.mountedOnItemId, hosts), isNull(items.deletedAt)))
    .all()
    .filter(
      (r) =>
        r.status === status &&
        !hosts.includes(r.id) &&
        !(r.partOfItemId && (itemIds.includes(r.partOfItemId) || hosts.includes(r.partOfItemId))),
    );
  return summaries(db, collectionId, rows).sort(byName);
}
