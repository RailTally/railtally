// Items (roadmap 1.5): the things you actually have (or want, or had).
//
//  - An item may point at a product (what was made) and then inherits its category and,
//    unless given, its factory road name/number/paint as both "delivered" and "current".
//  - Category decides which detail records exist (equipment, locomotive, structure,
//    electronics). They are created with the item, so "convert to owned" copies nothing.
//  - Status changes only through changeItemStatus, which enforces the allowed transitions
//    and writes an item_events row. ETA changes also write an item_events row.
//  - Current road name/number/paint may be edited directly only while the item is
//    draft, wishlist or preordered. After that they change through a modification.
//  - Callers with only `write:draft` access (MCP tokens) create and edit draft items only.

import type { Db } from '@railtally/db';
import {
  auditLog,
  itemElectronics,
  itemEquipment,
  itemEvents,
  itemLocomotive,
  itemStructure,
  items,
  itemTags,
  members,
  modifications,
  orderLines,
  orders,
  referenceValues,
  series,
  seriesEntries,
  seriesEntryProducts,
} from '@railtally/db/schema';
import { type CATEGORIES, GONE_STATUSES, type ItemStatus } from '@railtally/shared';
import { and, asc, desc, eq, gte, inArray, isNull, ne, or, type SQL } from 'drizzle-orm';
import { diffFields, writeAudit } from '../audit.ts';
import { type Context, checkReferenceLinks, checkVersion } from '../common.ts';
import { CoreError } from '../errors.ts';
import { type Message, messageText, msg } from '../messages.ts';
import { normalizeRoadNumber } from '../normalize.ts';
import { applyOrderTrackFixes, checkLotPackSize, getProduct, type OrderTrackFix } from '../products/service.ts';
import { reindexItems, searchItems } from '../search.ts';
import { parseInput } from '../validation.ts';
import {
  ChangeStatus,
  CreateItem,
  type CreateItemInput,
  DETAIL_LINKS,
  DETAILS_FOR_CATEGORY,
  ITEM_LINKS,
  LOT_COPY_FIELDS,
  UndoStatusChange,
  UpdateItem,
  type UpdateItemInput,
} from './schemas.ts';
import { sendSetTrack, takeBackSetTrack } from './sets.ts';

export type ItemRow = typeof items.$inferSelect;
export type ItemEventRow = typeof itemEvents.$inferSelect;
type Category = (typeof CATEGORIES)[number];
type DetailKey = 'equipment' | 'locomotive' | 'structure' | 'electronics';

export interface ItemView extends ItemRow {
  equipment: typeof itemEquipment.$inferSelect | null;
  locomotive: typeof itemLocomotive.$inferSelect | null;
  structure: typeof itemStructure.$inferSelect | null;
  electronics: typeof itemElectronics.$inferSelect | null;
  tagIds: string[];
  /** How many times the expected date was pushed back (see isSlip). */
  slipCount: number;
  /** Current road name, number, mark and paint change only through a modification (owned, or one changed them). */
  roadLocked: boolean;
}

export interface ItemWriteOptions {
  /** The caller may only create/edit drafts (an API token with `write:draft` but not `write`). */
  draftOnly?: boolean;
}

/** Set only by the packs module, never from API input. */
export interface ItemInternalOptions {
  role?: 'normal' | 'pack';
  partOfItemId?: string;
  costWeight?: number;
}

const DETAIL_TABLES = {
  equipment: itemEquipment,
  locomotive: itemLocomotive,
  structure: itemStructure,
  electronics: itemElectronics,
} as const;

const DETAIL_KEYS = Object.keys(DETAIL_TABLES) as DetailKey[];

/** Statuses in which the current road name/number/paint may still be typed in directly. */
const ROAD_EDITABLE: readonly ItemStatus[] = ['draft', 'wishlist', 'preordered'];
const ROAD_FIELDS = ['currentRoadNameId', 'currentRoadNumber', 'currentReportingMark', 'currentPaintSchemeId'] as const;

const GONE: readonly ItemStatus[] = GONE_STATUSES;

const ROAD_COLUMNS = new Set([
  'current_road_name_id',
  'current_road_number',
  'current_reporting_mark',
  'current_paint_scheme_id',
]);

/** Whether a live modification has changed this item's current road name, number, mark or paint. */
function roadChangedByModification(db: Db, itemId: string): boolean {
  return db
    .select({ changes: modifications.changes })
    .from(modifications)
    .where(and(eq(modifications.itemId, itemId), isNull(modifications.deletedAt)))
    .all()
    .some((m) => m.changes.some((c) => ROAD_COLUMNS.has(c.field)));
}

/** Allowed status moves (docs/data-model.md §10.1). Draft can go anywhere except back to draft. */
const TRANSITIONS: Record<ItemStatus, readonly ItemStatus[]> = {
  draft: ['wishlist', 'preordered', 'owned', ...GONE],
  // draft: bought at a show (quick add), reviewed at home; needs a draftSource.
  wishlist: ['preordered', 'owned', 'draft'],
  preordered: ['owned', 'wishlist'],
  owned: GONE,
  sold: ['owned'],
  traded: ['owned'],
  given_away: ['owned'],
  lost: ['owned'],
  disposed: ['owned'],
};

export function canTransition(from: ItemStatus, to: ItemStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

// --- Mapping ------------------------------------------------------------------------

type ItemFields = Omit<CreateItemInput, DetailKey | 'tagIds'>;

/** API-shaped input -> item columns. Only keys present in the input are returned. */
function toColumns(input: Partial<ItemFields>): Partial<typeof items.$inferInsert> {
  const out: Record<string, unknown> = {};
  const pair = (value: unknown, a: string, b: string, ka: string, kb: string) => {
    const v = value as Record<string, unknown> | null;
    out[a] = v?.[ka] ?? null;
    out[b] = v?.[kb] ?? null;
  };
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    switch (key) {
      case 'eta':
        pair(value, 'etaOn', 'etaPrecision', 'on', 'precision');
        break;
      case 'acquired':
        pair(value, 'acquiredOn', 'acquiredPrecision', 'on', 'precision');
        break;
      case 'wishlistMaxPrice':
        pair(value, 'wishlistMaxPriceMinor', 'wishlistCurrency', 'amountMinor', 'currency');
        break;
      case 'estimatedCost':
        pair(value, 'estimatedCostMinor', 'estimatedCostCurrency', 'amountMinor', 'currency');
        break;
      case 'pricePaid':
        pair(value, 'pricePaidMinor', 'pricePaidCurrency', 'amountMinor', 'currency');
        break;
      case 'askingPrice':
        pair(value, 'askingPriceMinor', 'askingCurrency', 'amountMinor', 'currency');
        break;
      case 'deliveredRoadNumber':
        out.deliveredRoadNumber = value;
        out.deliveredRoadNumberNorm = normalizeRoadNumber(value as string | null);
        break;
      case 'currentRoadNumber':
        out.currentRoadNumber = value;
        out.currentRoadNumberNorm = normalizeRoadNumber(value as string | null);
        break;
      default:
        out[key] = value;
    }
  }
  return out as Partial<typeof items.$inferInsert>;
}

/** Item fields (input shape, already checked) → columns, with `*_norm` worked out. Used by transfers too. */
export const itemColumns = toColumns;

function splitInput<T extends Record<string, unknown>>(data: T) {
  const details: Partial<Record<DetailKey, Record<string, unknown>>> = {};
  const fields: Record<string, unknown> = {};
  let tagIds: string[] | undefined;
  for (const [key, value] of Object.entries(data)) {
    if ((DETAIL_KEYS as string[]).includes(key)) details[key as DetailKey] = value as Record<string, unknown>;
    else if (key === 'tagIds') tagIds = value as string[];
    else fields[key] = value;
  }
  return { details, fields, tagIds };
}

// --- Checks -------------------------------------------------------------------------

function invalid(field: string, message: Message): CoreError {
  return new CoreError('validation_failed', message, { fields: { [field]: [message.text] } });
}

/**
 * A counted track item is only what the piece is (§13 2026-12-11): it never takes a price,
 * date, condition or place, isn't put up for sale as a whole and is never preordered (its
 * orders bring the pieces).
 */
/**
 * The asking price and the sale note belong to an item that is for sale (FS1, decided 2026-12-14):
 * once it isn't, both are cleared, so a later tick starts clean and nothing stale prints.
 */
function clearSaleFieldsUnlessForSale(fields: Record<string, unknown>, forSale: boolean): void {
  if (forSale) return;
  fields.askingPrice = null;
  fields.saleNote = null;
}

function checkLotFields(input: Record<string, unknown>, status?: ItemStatus): void {
  const given: string[] = LOT_COPY_FIELDS.filter((f) => input[f] !== undefined && input[f] !== null);
  if (input.forSale === true) given.push('forSale');
  if (typeof input.saleNote === 'string') given.push('saleNote');
  if (given.length > 0) {
    throw new CoreError('validation_failed', msg('items.lotIsOnlyThePiece'), {
      fields: Object.fromEntries(given.map((f) => [f, ['not on counted track']])),
    });
  }
  if (status === 'preordered') throw invalid('status', msg('items.lotNotPreordered'));
}

function checkDetailsAllowed(category: Category, details: Partial<Record<DetailKey, unknown>>): void {
  const allowed = DETAILS_FOR_CATEGORY[category];
  for (const key of Object.keys(details) as DetailKey[]) {
    if (!allowed.includes(key))
      throw invalid(key, msg('items.noDetailsForCategory', { category: category.replace('_', ' '), section: key }));
  }
}

function checkItemLinks(
  db: Db,
  ctx: Context,
  _itemId: string | null,
  fields: Record<string, unknown>,
  details: Partial<Record<DetailKey, Record<string, unknown>>>,
  tagIds: string[] | undefined,
): void {
  checkReferenceLinks(db, ctx.collectionId, ITEM_LINKS, fields);
  for (const [key, values] of Object.entries(details)) {
    checkReferenceLinks(db, ctx.collectionId, DETAIL_LINKS[key] ?? {}, values ?? {});
  }
  for (const tagId of tagIds ?? []) checkReferenceLinks(db, ctx.collectionId, { tagIds: 'tag' }, { tagIds: tagId });
  if (typeof fields.ownerMemberId === 'string') {
    const member = db
      .select({ id: members.id })
      .from(members)
      .where(
        and(
          eq(members.id, fields.ownerMemberId),
          eq(members.collectionId, ctx.collectionId),
          isNull(members.deletedAt),
        ),
      )
      .get();
    if (!member) throw invalid('ownerMemberId', msg('items.ownermemberidMemberCollection'));
  }
  if (typeof fields.productId === 'string') {
    const p = getProduct(db, ctx.collectionId, fields.productId);
    if (p.deletedAt !== null) throw invalid('productId', msg('items.productTrash'));
  }
}

/** Car types (global keys) of rolling stock that can ride on a car: containers and trailers. */
const LOAD_CAR_TYPES: readonly string[] = ['car_type:container', 'car_type:highway-trailer'];
/** Categories that can always ride on a car: loads (accessories), road vehicles, loose decoders. */
const LOAD_CATEGORIES: readonly Category[] = ['accessory', 'vehicle', 'electronics'];

/** Ids of the car types that count as a container or trailer: those, and any sub-type below them. */
export function loadCarTypeIds(db: Db): Set<string> {
  const types = db
    .select({ id: referenceValues.id, parentId: referenceValues.parentId, globalKey: referenceValues.globalKey })
    .from(referenceValues)
    .where(eq(referenceValues.listKey, 'car_type'))
    .all();
  const byId = new Map(types.map((t) => [t.id, t]));
  const result = new Set<string>();
  for (const t of types) {
    // Walk up the parents (a merge can leave a sub-type below a sub-type); `seen` stops a cycle.
    const seen = new Set<string>();
    for (
      let cur: (typeof types)[number] | undefined = t;
      cur && !seen.has(cur.id);
      cur = byId.get(cur.parentId ?? '')
    ) {
      seen.add(cur.id);
      if (cur.globalKey && LOAD_CAR_TYPES.includes(cur.globalKey)) {
        result.add(t.id);
        break;
      }
    }
  }
  return result;
}

/**
 * Whether an item of this category and car type can be a load (§13 2026-12-19). Rolling stock
 * qualifies only as an intermodal container or highway trailer (a sub-type counts too);
 * locomotives, and every other car, never do. Pass `loadTypes` (from loadCarTypeIds) when
 * checking many items.
 */
export function isLoadKind(
  db: Db,
  category: Category,
  carTypeId: string | null | undefined,
  loadTypes?: Set<string>,
): boolean {
  if (LOAD_CATEGORIES.includes(category)) return true;
  if (category !== 'rolling_stock' || !carTypeId) return false;
  return (loadTypes ?? loadCarTypeIds(db)).has(carTypeId);
}

/** Car types of these items (by id), in a few bulk queries. */
export function itemCarTypeIds(db: Db, itemIds: string[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (let i = 0; i < itemIds.length; i += 500) {
    const rows = db
      .select({ itemId: itemEquipment.itemId, carTypeId: itemEquipment.carTypeId })
      .from(itemEquipment)
      .where(inArray(itemEquipment.itemId, itemIds.slice(i, i + 500)))
      .all();
    for (const r of rows) out.set(r.itemId, r.carTypeId);
  }
  return out;
}

/** The car type an item has now, or the one a change to its equipment details sets. */
export function itemCarTypeId(db: Db, itemId: string | null, details?: Record<string, unknown>): string | null {
  const given = details?.carTypeId;
  if (typeof given === 'string') return given;
  if (given === null || !itemId) return null;
  return db.select().from(itemEquipment).where(eq(itemEquipment.itemId, itemId)).get()?.carTypeId ?? null;
}

/** Categories a load (or a loose decoder) can ride on (§13 2026-12-11). */
const MOUNT_HOSTS: readonly Category[] = ['rolling_stock', 'locomotive'];

/**
 * Rules for putting an item on a car (`mountedOnItemId`, §13 2026-12-11): the car is live
 * rolling stock or a locomotive in this collection and still in it (not gone), neither is a
 * set, and it's one level only: the car rides on nothing, and the item carries nothing.
 */
function checkMount(
  db: Db,
  collectionId: string,
  self: { id: string | null; role: ItemRow['role']; status: ItemStatus; category: Category },
  hostId: string,
  carTypeId: string | null,
): void {
  if (hostId === self.id) throw invalid('mountedOnItemId', msg('items.itemCannotMountedItself'));
  const host = getLiveItemRow(db, collectionId, hostId);
  if (!MOUNT_HOSTS.includes(host.category)) throw invalid('mountedOnItemId', msg('items.mountHostKind'));
  if (host.role === 'pack' || self.role === 'pack') throw invalid('mountedOnItemId', msg('items.mountSet'));
  if (!isLoadKind(db, self.category, carTypeId)) throw invalid('mountedOnItemId', msg('items.mountNotALoad'));
  if (GONE.includes(host.status) || GONE.includes(self.status)) {
    throw invalid('mountedOnItemId', msg('items.mountGone'));
  }
  if (host.mountedOnItemId) throw invalid('mountedOnItemId', msg('items.mountHostRides'));
  if (self.id && carriedItemIds(db, collectionId, self.id).length > 0) {
    throw invalid('mountedOnItemId', msg('items.mountCarries'));
  }
}

/** Live items riding on this one (loads on a car, a decoder in a loco). */
export function carriedItemIds(db: Db, collectionId: string, itemId: string): string[] {
  return db
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.collectionId, collectionId), eq(items.mountedOnItemId, itemId), isNull(items.deletedAt)))
    .all()
    .map((r) => r.id);
}

/**
 * Live items riding on any of `hostIds` that aren't in `hostIds` themselves stop riding (an
 * audited update each): for cars leaving this collection without their loads.
 */
export function unlinkLoads(db: Db, ctx: Context, hostIds: string[]): void {
  if (hostIds.length === 0) return;
  const now = Date.now();
  const riding = db
    .select()
    .from(items)
    .where(
      and(eq(items.collectionId, ctx.collectionId), inArray(items.mountedOnItemId, hostIds), isNull(items.deletedAt)),
    )
    .all()
    .filter((load) => !hostIds.includes(load.id));
  for (const load of riding) unlinkLoad(db, ctx, load, now);
}

function unlinkLoad(db: Db, ctx: Context, load: ItemRow, now: number): void {
  db.update(items)
    .set({ mountedOnItemId: null, version: load.version + 1, updatedAt: now })
    .where(eq(items.id, load.id))
    .run();
  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'update',
    targetType: 'items',
    targetId: load.id,
    changes: { mountedOnItemId: [load.mountedOnItemId, null] },
  });
}

// --- Reading ------------------------------------------------------------------------

function getItemRow(db: Db, collectionId: string, itemId: string): ItemRow {
  const row = db
    .select()
    .from(items)
    .where(and(eq(items.id, itemId), eq(items.collectionId, collectionId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('items.suchItemCollection'), { itemId });
  return row;
}

function getLiveItemRow(db: Db, collectionId: string, itemId: string): ItemRow {
  const row = getItemRow(db, collectionId, itemId);
  if (row.deletedAt !== null) throw new CoreError('not_found', msg('items.itemTrash'), { itemId });
  return row;
}

/** True when an expected date moved later. */
export function isSlip(fromOn: string | null, toOn: string | null): boolean {
  return fromOn !== null && toOn !== null && toOn > fromOn;
}

/** How many times each item's expected date was pushed back. */
export function slipCounts(db: Db, collectionId: string, itemIds: string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (itemIds.length === 0) return out;
  const rows = db
    .select({ itemId: itemEvents.itemId, from: itemEvents.fromEtaOn, to: itemEvents.toEtaOn })
    .from(itemEvents)
    .where(
      and(eq(itemEvents.collectionId, collectionId), eq(itemEvents.kind, 'eta'), inArray(itemEvents.itemId, itemIds)),
    )
    .all();
  for (const r of rows) if (isSlip(r.from, r.to)) out.set(r.itemId, (out.get(r.itemId) ?? 0) + 1);
  return out;
}

export function getItem(db: Db, collectionId: string, itemId: string): ItemView {
  const row = getItemRow(db, collectionId, itemId);
  const detail = <K extends DetailKey>(key: K) => {
    const table = DETAIL_TABLES[key];
    return (db.select().from(table).where(eq(table.itemId, itemId)).get() ?? null) as ItemView[K];
  };
  const tagIds = db
    .select({ tagId: itemTags.tagId })
    .from(itemTags)
    .where(eq(itemTags.itemId, itemId))
    .all()
    .map((r) => r.tagId)
    .sort();
  return {
    ...row,
    equipment: detail('equipment'),
    locomotive: detail('locomotive'),
    structure: detail('structure'),
    electronics: detail('electronics'),
    tagIds,
    slipCount: slipCounts(db, collectionId, [itemId]).get(itemId) ?? 0,
    roadLocked: !ROAD_EDITABLE.includes(row.status) || roadChangedByModification(db, itemId),
  };
}

export interface ItemListOptions {
  status?: ItemStatus[];
  category?: Category;
  productId?: string;
  locationId?: string;
  tagId?: string;
  /** Items whose catalog entry is in a live entry of this series (Series page, SR3). */
  seriesId?: string;
  /** An item owner's id, or 'collection' for items with no owner (decided 2026-11-28). */
  ownerMemberId?: string;
  /** Only items marked for sale (the items list's For sale tab, FS1). */
  forSale?: boolean;
  /** Search text (words and codes); results come back best match first. */
  q?: string;
  limit?: number;
  offset?: number;
}

export function listItems(db: Db, collectionId: string, opts: ItemListOptions = {}): ItemRow[] {
  const where: SQL[] = [eq(items.collectionId, collectionId), isNull(items.deletedAt)];
  if (opts.status && opts.status.length > 0) where.push(inArray(items.status, opts.status));
  if (opts.category) where.push(eq(items.category, opts.category));
  if (opts.productId) where.push(eq(items.productId, opts.productId));
  if (opts.locationId) where.push(eq(items.locationId, opts.locationId));
  if (opts.forSale) where.push(eq(items.forSale, true));
  if (opts.ownerMemberId) {
    where.push(
      opts.ownerMemberId === 'collection' ? isNull(items.ownerMemberId) : eq(items.ownerMemberId, opts.ownerMemberId),
    );
  }
  if (opts.tagId) {
    const tagged = db
      .select({ itemId: itemTags.itemId })
      .from(itemTags)
      .where(eq(itemTags.tagId, opts.tagId))
      .all()
      .map((r) => r.itemId);
    if (tagged.length === 0) return [];
    where.push(inArray(items.id, tagged));
  }
  if (opts.seriesId) {
    const linked = db
      .select({ productId: seriesEntryProducts.productId })
      .from(seriesEntryProducts)
      .innerJoin(seriesEntries, eq(seriesEntries.id, seriesEntryProducts.entryId))
      // A series in the trash or merged away lists nothing (Codex review of b1c7657).
      .innerJoin(series, eq(series.id, seriesEntryProducts.seriesId))
      .where(
        and(
          eq(seriesEntryProducts.collectionId, collectionId),
          eq(seriesEntryProducts.seriesId, opts.seriesId),
          isNull(seriesEntries.deletedAt),
          isNull(series.deletedAt),
          isNull(series.mergedIntoId),
        ),
      )
      .all()
      .map((r) => r.productId);
    if (linked.length === 0) return [];
    where.push(inArray(items.productId, linked));
  }
  const limit = Math.min(opts.limit ?? 200, 1000);
  const offset = opts.offset ?? 0;
  if (opts.q?.trim()) {
    // Every match, then the other filters: cutting the matches first could leave out the very
    // item the filters were looking for (Codex adversarial review 2026-12-09, batch 7).
    const order = searchItems(db, collectionId, opts.q, { status: opts.status, limit: null }).map((h) => h.itemId);
    if (order.length === 0) return [];
    const rank = new Map(order.map((id, i) => [id, i]));
    const rows: ItemRow[] = [];
    for (let i = 0; i < order.length; i += 500) {
      rows.push(
        ...db
          .select()
          .from(items)
          .where(and(...where, inArray(items.id, order.slice(i, i + 500))))
          .all(),
      );
    }
    return rows.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0)).slice(offset, offset + limit);
  }
  return db
    .select()
    .from(items)
    .where(and(...where))
    .orderBy(desc(items.createdAt), asc(items.id))
    .limit(limit)
    .offset(offset)
    .all();
}

/**
 * Whether another page follows the one `opts` asks for. Bulk edit leaves packs out of a page,
 * so its pages can be short, even empty, before the end (Codex review #37).
 */
export function hasMoreItems(db: Db, collectionId: string, opts: ItemListOptions = {}): boolean {
  const limit = Math.min(opts.limit ?? 200, 1000);
  return listItems(db, collectionId, { ...opts, limit: 1, offset: (opts.offset ?? 0) + limit }).length > 0;
}

export function listItemEvents(db: Db, collectionId: string, itemId: string): ItemEventRow[] {
  getItemRow(db, collectionId, itemId);
  return db
    .select()
    .from(itemEvents)
    .where(eq(itemEvents.itemId, itemId))
    .orderBy(asc(itemEvents.occurredAt), asc(itemEvents.id))
    .all();
}

// --- Writing ------------------------------------------------------------------------

function writeDetails(
  tx: Db,
  itemId: string,
  category: Category,
  details: Partial<Record<DetailKey, Record<string, unknown>>>,
  creating: boolean,
): void {
  for (const key of DETAILS_FOR_CATEGORY[category]) {
    const table = DETAIL_TABLES[key];
    const values = details[key] ?? {};
    const exists = !creating && tx.select({ id: table.itemId }).from(table).where(eq(table.itemId, itemId)).get();
    if (!exists)
      tx.insert(table)
        .values({ itemId, ...values })
        .run();
    else if (Object.keys(values).length > 0) tx.update(table).set(values).where(eq(table.itemId, itemId)).run();
  }
}

function writeTags(tx: Db, itemId: string, tagIds: string[]): void {
  tx.delete(itemTags).where(eq(itemTags.itemId, itemId)).run();
  for (const tagId of new Set(tagIds)) tx.insert(itemTags).values({ itemId, tagId }).run();
}

export function createItem(
  db: Db,
  ctx: Context,
  input: unknown,
  opts: ItemWriteOptions = {},
  internal: ItemInternalOptions = {},
): ItemView {
  const data = parseInput(CreateItem, input);
  const { details, fields, tagIds } = splitInput(data);
  const product = data.productId ? getProduct(db, ctx.collectionId, data.productId) : null;

  const category = data.category ?? product?.category;
  if (!category) throw invalid('category', msg('items.pickCategoryProduct'));
  if (product && data.category && data.category !== product.category) {
    throw invalid('category', msg('items.productIsCategory', { category: product.category.replace('_', ' ') }));
  }
  checkDetailsAllowed(category, details);
  const role = internal.role ?? 'normal';
  if (role === 'pack' && Object.keys(details).length > 0) {
    throw invalid('role', msg('items.packHoldsOtherItems'));
  }

  const status: ItemStatus = data.status ?? (opts.draftOnly ? 'draft' : 'owned');
  if (opts.draftOnly && status !== 'draft') {
    throw new CoreError('forbidden', msg('items.tokenCreateDraftItems'));
  }
  if (status !== 'draft' && data.draftSource) {
    throw invalid('draftSource', msg('items.draftItemsHaveDraft'));
  }
  const draftSource = status === 'draft' ? (data.draftSource ?? (opts.draftOnly ? 'mcp' : 'quick_add')) : null;
  if (role !== 'pack' && data.trackingMode === 'lot') checkLotFields(data, status);

  // Road identity defaults: delivered <- product's factory values, current <- delivered.
  const delivered = {
    deliveredRoadNameId:
      data.deliveredRoadNameId !== undefined ? data.deliveredRoadNameId : (product?.factoryRoadNameId ?? null),
    deliveredRoadNumber:
      data.deliveredRoadNumber !== undefined ? data.deliveredRoadNumber : (product?.factoryRoadNumber ?? null),
    deliveredReportingMark:
      data.deliveredReportingMark !== undefined ? data.deliveredReportingMark : (product?.factoryReportingMark ?? null),
  };
  const current = {
    currentRoadNameId: data.currentRoadNameId !== undefined ? data.currentRoadNameId : delivered.deliveredRoadNameId,
    currentRoadNumber: data.currentRoadNumber !== undefined ? data.currentRoadNumber : delivered.deliveredRoadNumber,
    currentReportingMark:
      data.currentReportingMark !== undefined ? data.currentReportingMark : delivered.deliveredReportingMark,
    currentPaintSchemeId:
      data.currentPaintSchemeId !== undefined ? data.currentPaintSchemeId : (product?.factoryPaintSchemeId ?? null),
  };
  clearSaleFieldsUnlessForSale(fields, data.forSale === true);
  const allFields = { ...fields, ...delivered, ...current };
  checkItemLinks(db, ctx, null, allFields, details, tagIds);
  if (typeof fields.mountedOnItemId === 'string') {
    checkMount(
      db,
      ctx.collectionId,
      { id: null, role, status, category },
      fields.mountedOnItemId,
      itemCarTypeId(db, null, details.equipment),
    );
  }

  const now = Date.now();
  const id = db.transaction((tx) => {
    const t = tx as unknown as Db;
    const row = t
      .insert(items)
      .values({
        ...toColumns({ ...allFields, status: undefined, category: undefined, draftSource: undefined }),
        collectionId: ctx.collectionId,
        category,
        status,
        statusChangedAt: now,
        draftSource,
        role,
        partOfItemId: internal.partOfItemId ?? null,
        costWeight: internal.costWeight ?? 1,
        trackingMode: role === 'pack' ? 'unit' : (data.trackingMode ?? 'unit'),
        createdBy: ctx.actor.userId ?? null,
      })
      .returning()
      .get();
    if (role !== 'pack') writeDetails(t, row.id, category, details, true);
    if (tagIds) writeTags(t, row.id, tagIds);
    t.insert(itemEvents)
      .values({
        collectionId: ctx.collectionId,
        itemId: row.id,
        kind: 'status',
        fromStatus: null,
        toStatus: status,
        occurredAt: now,
        actorUserId: ctx.actor.userId ?? null,
      })
      .run();
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'create',
      targetType: 'items',
      targetId: row.id,
      changes: { status: [null, status], name: [null, row.name] },
    });
    return row.id;
  });
  reindexItems(db, [id]);
  return getItem(db, ctx.collectionId, id);
}

export function updateItem(
  db: Db,
  ctx: Context,
  itemId: string,
  input: unknown,
  opts: ItemWriteOptions = {},
): ItemView {
  const { version, ...patch } = parseInput(UpdateItem, input) as UpdateItemInput;
  const before = getItem(db, ctx.collectionId, itemId);
  if (before.deletedAt !== null) throw new CoreError('not_found', msg('items.itemTrash'), { itemId });
  if (opts.draftOnly && before.status !== 'draft') {
    throw new CoreError('forbidden', msg('items.tokenEditDraftItems'));
  }
  checkVersion(before.version, version);
  if (before.trackingMode === 'lot') checkLotFields(patch);
  const { details, fields, tagIds } = splitInput(patch);
  checkDetailsAllowed(before.category, details);
  if (before.role === 'pack' && Object.keys(details).length > 0) {
    throw invalid('role', msg('items.packHoldsOtherItems'));
  }

  // Locked once owned, and also once a modification has changed them: undoing an acquisition
  // puts the item back to preordered, but its road history stays the modifications' (Codex
  // adversarial review 2026-12-09, batch 7).
  if (before.roadLocked) {
    const touched = ROAD_FIELDS.filter((f) => fields[f] !== undefined);
    if (touched.length > 0) {
      throw new CoreError('validation_failed', msg('items.currentRoadNameNumber'), {
        fields: Object.fromEntries(touched.map((f) => [f, ['record a modification instead']])),
      });
    }
  }
  if (patch.productId) {
    const product = getProduct(db, ctx.collectionId, patch.productId);
    if (product.category !== before.category) {
      throw invalid('productId', msg('items.productIsOtherCategory', { category: product.category.replace('_', ' ') }));
    }
  }
  // A lot linked to another catalog entry takes its pack size: its sealed and opened packs must
  // stay whole, and what its orders brought is counted again in the new size (review C3).
  let packSizeFixes: OrderTrackFix[] = [];
  if (before.trackingMode === 'lot' && patch.productId !== undefined && patch.productId !== before.productId) {
    const size = (id: string | null) => (id ? getProduct(db, ctx.collectionId, id).piecesPerPack : 1);
    const next = size(patch.productId);
    if (next !== size(before.productId)) packSizeFixes = checkLotPackSize(db, itemId, next);
  }
  checkItemLinks(db, ctx, itemId, fields, details, tagIds);
  if (typeof fields.mountedOnItemId === 'string' && fields.mountedOnItemId !== before.mountedOnItemId) {
    checkMount(db, ctx.collectionId, before, fields.mountedOnItemId, itemCarTypeId(db, itemId, details.equipment));
  }

  if (patch.forSale !== undefined || patch.askingPrice !== undefined || patch.saleNote !== undefined) {
    clearSaleFieldsUnlessForSale(fields, patch.forSale ?? before.forSale);
  }
  const columns = toColumns(fields);
  const now = Date.now();
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const updated = t
      .update(items)
      .set({ ...columns, version: before.version + 1, updatedAt: now })
      .where(eq(items.id, itemId))
      .returning()
      .get();
    if (before.role !== 'pack') writeDetails(t, itemId, before.category, details, false);
    if (tagIds) writeTags(t, itemId, tagIds);
    applyOrderTrackFixes(t, ctx, packSizeFixes);

    if ('etaOn' in columns && (updated.etaOn !== before.etaOn || updated.etaPrecision !== before.etaPrecision)) {
      t.insert(itemEvents)
        .values({
          collectionId: ctx.collectionId,
          itemId,
          kind: 'eta',
          fromEtaOn: before.etaOn,
          toEtaOn: updated.etaOn,
          etaPrecision: updated.etaPrecision,
          occurredAt: now,
          actorUserId: ctx.actor.userId ?? null,
        })
        .run();
    }

    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of Object.keys(columns)) {
      const k = key as keyof ItemRow;
      if (JSON.stringify(before[k]) !== JSON.stringify(updated[k])) changes[key] = [before[k], updated[k]];
    }
    for (const [key, values] of Object.entries(details)) {
      const prior = (before[key as DetailKey] ?? {}) as Record<string, unknown>;
      for (const [field, value] of Object.entries(values ?? {})) {
        if (JSON.stringify(prior[field] ?? null) !== JSON.stringify(value)) {
          changes[`${key}.${field}`] = [prior[field] ?? null, value];
        }
      }
    }
    if (tagIds && JSON.stringify([...new Set(tagIds)].sort()) !== JSON.stringify(before.tagIds)) {
      changes.tagIds = [before.tagIds, [...new Set(tagIds)].sort()];
    }
    if (Object.keys(changes).length > 0) {
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'items',
        targetId: itemId,
        changes,
      });
    }
  });
  reindexItems(db, [itemId]);
  return getItem(db, ctx.collectionId, itemId);
}

/**
 * The For sale tick across a status change (decided 2026-12-16, §13). An item leaving owned (sold,
 * traded, given away, lost, back to preordered) comes off the For sale tab: its tick goes, while
 * the asking price and sale note stay on the item for reference. Coming straight back to owned
 * from that move (an undo, a cancelled or deleted sale) puts the tick back. The columns to set
 * and the audit changes.
 */
function saleTickFor(
  db: Db,
  collectionId: string,
  row: ItemRow,
  to: ItemStatus,
): { set: Partial<ItemRow>; changes: Record<string, [unknown, unknown]> } {
  if (to !== 'owned') {
    if (!row.forSale) return { set: {}, changes: {} };
    return { set: { forSale: false }, changes: { forSale: [true, false] } };
  }
  if (row.forSale || row.trackingMode === 'lot' || !tickTakenByLastMove(db, collectionId, row)) {
    return { set: {}, changes: {} };
  }
  return { set: { forSale: true }, changes: { forSale: [false, true] } };
}

/** Whether the item's latest status change was its move off owned, and that move took the tick off. */
function tickTakenByLastMove(db: Db, collectionId: string, row: ItemRow): boolean {
  const last = latestStatusEvent(db, collectionId, row.id);
  if (!last || last.fromStatus !== 'owned' || last.toStatus !== row.status) return false;
  // That change's audit entry says what it did to the tick.
  const entries = db
    .select({ changes: auditLog.changes })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.collectionId, collectionId),
        eq(auditLog.targetType, 'items'),
        eq(auditLog.targetId, row.id),
        gte(auditLog.occurredAt, last.occurredAt),
      ),
    )
    // The newest matching entry: two moves in the same millisecond must not pick the older one.
    .orderBy(desc(auditLog.id))
    .all();
  const change = entries.find((e) => e.changes.status?.[0] === 'owned' && e.changes.status[1] === row.status);
  return change?.changes.forSale?.[0] === true;
}

/**
 * Moves an item to a new status. With `cascade`, pack children that were in the same
 * status move too (selling a 3-pack sells the three cars).
 */
export function changeItemStatus(db: Db, ctx: Context, itemId: string, input: unknown): ItemView {
  const data = parseInput(ChangeStatus, input);
  const before = getLiveItemRow(db, ctx.collectionId, itemId);
  checkVersion(before.version, data.version);
  if (before.status === data.to) return getItem(db, ctx.collectionId, itemId);
  if (!canTransition(before.status, data.to)) {
    throw new CoreError('validation_failed', msg('items.badTransition', { from: before.status, to: data.to }), {
      fields: { to: [`not allowed from ${before.status}`] },
      allowed: TRANSITIONS[before.status],
    });
  }
  if (before.status === 'sold' && data.to === 'owned') refuseIfOnLiveSale(db, ctx.collectionId, before);
  if (before.trackingMode === 'lot' && data.to === 'preordered') throw invalid('to', msg('items.lotNotPreordered'));
  if (data.to === 'draft' && !before.draftSource && !data.draftSource) {
    throw new CoreError('validation_failed', msg('items.sayWhereDraftCame'), {
      fields: { draftSource: ['required'] },
    });
  }
  const now = Date.now();
  // A child sold on its own sale stays sold when its pack goes back to owned: that's how it
  // was before the pack was sold (adversarial review 2026-12-09 #2 and its follow-up).
  const children = (
    data.cascade
      ? db
          .select()
          .from(items)
          .where(and(eq(items.partOfItemId, itemId), eq(items.status, before.status), isNull(items.deletedAt)))
          .all()
      : []
  ).filter(
    (child) =>
      !(
        before.status === 'sold' &&
        data.to === 'owned' &&
        liveSaleFor(db, ctx.collectionId, { id: child.id, partOfItemId: null })
      ),
  );
  const { follow: loads, unlink } = loadsForStatusChange(db, ctx.collectionId, before, children, data);

  db.transaction((tx) => {
    const t = tx as unknown as Db;
    for (const load of unlink) unlinkLoad(t, ctx, load, now);
    for (const row of [before, ...children, ...loads]) {
      const sale = saleTickFor(t, ctx.collectionId, row, data.to);
      t.update(items)
        .set({
          ...sale.set,
          status: data.to,
          statusChangedAt: now,
          draftSource: data.to === 'draft' ? (row.draftSource ?? data.draftSource ?? null) : null,
          version: row.version + 1,
          updatedAt: now,
        })
        .where(eq(items.id, row.id))
        .run();
      t.insert(itemEvents)
        .values({
          collectionId: ctx.collectionId,
          itemId: row.id,
          kind: 'status',
          fromStatus: row.status,
          toStatus: data.to,
          occurredAt: now,
          effectiveOn: data.effectiveOn ?? null,
          reason: data.reason ?? null,
          actorUserId: ctx.actor.userId ?? null,
        })
        .run();
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'items',
        targetId: row.id,
        changes: { status: [row.status, data.to], ...sale.changes },
      });
    }
    // A set becoming owned sends its track (what hasn't gone yet) to the Track page.
    if (before.role === 'pack' && data.to === 'owned') sendSetTrack(t, ctx, itemId, data.effectiveOn ?? localDay(now));
  });
  return getItem(db, ctx.collectionId, itemId);
}

/**
 * What a status change does to the loads riding on the item (and on a set's items, when they
 * move too), §13 2026-12-11. Only a car leaving the collection or coming back to it takes its
 * loads along, and only loads that were in the car's status (a preordered load stays
 * preordered). With `loads: 'stay'` a car leaving lets those loads go: they're unlinked and
 * stay where they are. A load on a live sale (its own, or its set's) never comes back with its car.
 */
function loadsForStatusChange(
  db: Db,
  collectionId: string,
  before: ItemRow,
  children: ItemRow[],
  data: { to: ItemStatus; loads?: 'follow' | 'stay' | undefined },
): { follow: ItemRow[]; unlink: ItemRow[] } {
  const leaving = !GONE.includes(before.status) && GONE.includes(data.to);
  const returning = GONE.includes(before.status) && data.to === 'owned';
  if (!leaving && !returning) return { follow: [], unlink: [] };
  const hosts = [before, ...children].map((r) => r.id);
  const riding = db
    .select()
    .from(items)
    .where(and(eq(items.collectionId, collectionId), inArray(items.mountedOnItemId, hosts), isNull(items.deletedAt)))
    .all()
    .filter((load) => load.status === before.status && !hosts.includes(load.id));
  if (data.loads === 'stay') return { follow: [], unlink: leaving ? riding : [] };
  const follow = riding.filter(
    (load) =>
      canTransition(load.status, data.to) &&
      !(returning && before.status === 'sold' && liveSaleFor(db, collectionId, load)),
  );
  return { follow, unlink: [] };
}

/** The item's latest status change (a row in item_events), or null when it has none. */
function latestStatusEvent(db: Db, collectionId: string, itemId: string): ItemEventRow | null {
  return (
    db
      .select()
      .from(itemEvents)
      .where(
        and(eq(itemEvents.collectionId, collectionId), eq(itemEvents.itemId, itemId), eq(itemEvents.kind, 'status')),
      )
      .orderBy(desc(itemEvents.occurredAt), desc(itemEvents.id))
      .limit(1)
      .get() ?? null
  );
}

/**
 * Sold → owned only once no live sale lists the item (or its set): delete or cancel the sale
 * instead, which puts it back itself (L2 review B4). Every path that moves an item from sold
 * to owned calls this: a status change, each child of a cascade, and undo (adversarial review
 * 2026-12-09 #1, #2).
 */
function refuseIfOnLiveSale(db: Db, collectionId: string, row: Pick<ItemRow, 'id' | 'partOfItemId'>): void {
  const onSale = liveSaleFor(db, collectionId, row);
  if (onSale) {
    throw new CoreError('validation_failed', msg('items.stillOnSale', { order: onSale.orderNumber ?? '' }), {
      fields: { to: ['on a sale'] },
    });
  }
}

/** The live (not trashed, not cancelled) sale listing the item or its set, if any. */
function liveSaleFor(
  db: Db,
  collectionId: string,
  row: Pick<ItemRow, 'id' | 'partOfItemId'>,
): { orderNumber: string | null } | undefined {
  return db
    .select({ orderNumber: orders.orderNumber })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .where(
      and(
        eq(orderLines.collectionId, collectionId),
        row.partOfItemId
          ? or(eq(orderLines.itemId, row.id), eq(orderLines.itemId, row.partOfItemId))
          : eq(orderLines.itemId, row.id),
        eq(orders.direction, 'sale'),
        isNull(orders.deletedAt),
        ne(orders.status, 'cancelled'),
      ),
    )
    .get();
}

/**
 * Can the status change `ev` be undone? Yes when the item is still where that change left it
 * and the change did not come from `sold` (a sale is undone by cancelling or deleting the
 * sale) or `draft` (the draft source is cleared on leaving draft and can't be recovered).
 */
function undoableEvent(db: Db, collectionId: string, itemId: string, ev: ItemEventRow): boolean {
  if (!ev.fromStatus || ev.fromStatus === 'sold' || ev.fromStatus === 'draft') return false;
  const row = getItemRow(db, collectionId, itemId);
  if (row.deletedAt !== null || row.status !== ev.toStatus) return false;
  // Counted track is never preordered (§13 2026-12-11), even when it was before that rule.
  if (row.trackingMode === 'lot' && ev.fromStatus === 'preordered') return false;
  // A sale's own owned → sold step is undone by deleting or cancelling the sale.
  return !(ev.toStatus === 'sold' && ev.fromStatus === 'owned' && liveSaleFor(db, collectionId, row));
}

/**
 * The status change the item's Undo button would reverse, or null. Only the latest change
 * can be undone, so the history stays a true record: an undo is itself a new change, and
 * undoing it again is a redo.
 */
export function undoableStatusChange(db: Db, collectionId: string, itemId: string): ItemEventRow | null {
  const last = latestStatusEvent(db, collectionId, itemId);
  return last && undoableEvent(db, collectionId, itemId, last) ? last : null;
}

/**
 * Put the item back the way it was before its latest status change (e.g. a preordered item
 * wrongly moved to owned goes back to preordered). Writes a new item_events row and an audit
 * entry; it doesn't delete anything. For a pack, children that moved in the same change go
 * back too. Bypasses the transition table on purpose: the reverse move isn't a normal one.
 */
export function undoStatusChange(db: Db, ctx: Context, itemId: string, input: unknown): ItemView {
  const data = parseInput(UndoStatusChange, input);
  const before = getLiveItemRow(db, ctx.collectionId, itemId);
  checkVersion(before.version, data.version);
  const last = latestStatusEvent(db, ctx.collectionId, itemId);
  if (!last || last.id !== data.eventId) {
    throw new CoreError('validation_failed', msg('items.undoNotLatest'), { eventId: data.eventId });
  }
  if (!undoableEvent(db, ctx.collectionId, itemId, last) || !last.fromStatus) {
    throw new CoreError(
      'validation_failed',
      msg('items.undoNotAllowed', { from: last.fromStatus ?? '', to: last.toStatus ?? '' }),
      {
        fields: { eventId: ['not undoable'] },
      },
    );
  }

  // Steps: the pack itself, plus children whose latest status change is the same one
  // (same moment, same target), each going back to the status it came from.
  // Loads riding on it (or on a set's items) that moved in the same change go back too.
  const steps: { row: ItemRow; to: ItemStatus }[] = [{ row: before, to: last.fromStatus as ItemStatus }];
  {
    const setItems =
      before.role === 'pack'
        ? db
            .select()
            .from(items)
            .where(
              and(eq(items.collectionId, ctx.collectionId), eq(items.partOfItemId, itemId), isNull(items.deletedAt)),
            )
            .all()
        : [];
    const hosts = [itemId, ...setItems.map((k) => k.id)];
    const riding = db
      .select()
      .from(items)
      .where(
        and(eq(items.collectionId, ctx.collectionId), inArray(items.mountedOnItemId, hosts), isNull(items.deletedAt)),
      )
      .all();
    const kids = [...setItems, ...riding.filter((r) => !hosts.includes(r.id))];
    const moved = kids.length
      ? db
          .select()
          .from(itemEvents)
          .where(
            and(
              eq(itemEvents.collectionId, ctx.collectionId),
              eq(itemEvents.kind, 'status'),
              eq(itemEvents.occurredAt, last.occurredAt),
              inArray(
                itemEvents.itemId,
                kids.map((k) => k.id),
              ),
            ),
          )
          .all()
      : [];
    for (const ev of moved) {
      const kid = kids.find((k) => k.id === ev.itemId);
      if (!kid || !ev.fromStatus || ev.toStatus !== last.toStatus) continue;
      // Only a child still sitting in this change (its latest status change) moves back.
      const stillThere = kid.status === ev.toStatus && latestStatusEvent(db, ctx.collectionId, kid.id)?.id === ev.id;
      if (stillThere && ev.fromStatus !== 'sold' && ev.fromStatus !== 'draft') {
        steps.push({ row: kid, to: ev.fromStatus as ItemStatus });
      }
    }
  }

  // Undoing a sale's owned → sold step would put the item back while the sale still counts it.
  for (const { row, to } of steps) {
    if (row.status === 'sold' && to === 'owned') refuseIfOnLiveSale(db, ctx.collectionId, row);
  }

  const now = Date.now();
  const reason = messageText('items.undoneReason');
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    for (const { row, to } of steps) {
      // Undoing a move off owned puts the For sale tick back if that move took it off.
      const sale = saleTickFor(t, ctx.collectionId, row, to);
      t.update(items)
        .set({
          ...sale.set,
          status: to,
          statusChangedAt: now,
          draftSource: null,
          version: row.version + 1,
          updatedAt: now,
        })
        .where(eq(items.id, row.id))
        .run();
      t.insert(itemEvents)
        .values({
          collectionId: ctx.collectionId,
          itemId: row.id,
          kind: 'status',
          fromStatus: row.status,
          toStatus: to,
          occurredAt: now,
          effectiveOn: null,
          reason,
          actorUserId: ctx.actor.userId ?? null,
        })
        .run();
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'items',
        targetId: row.id,
        changes: { status: [row.status, to], ...sale.changes },
      });
      // Keep the Track page in step with a set (mirrors changeItemStatus).
      if (row.role === 'pack' && row.status === 'owned') takeBackSetTrack(t, ctx, row.id, localDay(now), reason);
      if (row.role === 'pack' && to === 'owned') sendSetTrack(t, ctx, row.id, localDay(now));
    }
  });
  return getItem(db, ctx.collectionId, itemId);
}

/** A day (YYYY-MM-DD) where the server runs. */
function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function deleteItem(db: Db, ctx: Context, itemId: string, opts: ItemWriteOptions = {}): void {
  const before = getLiveItemRow(db, ctx.collectionId, itemId);
  if (opts.draftOnly && before.status !== 'draft') {
    throw new CoreError('forbidden', msg('items.tokenDeleteDraftItems'));
  }
  const now = Date.now();
  // Trashing a pack trashes its live children with the same timestamp, so restore can
  // bring back exactly those.
  const children = db
    .select()
    .from(items)
    .where(and(eq(items.partOfItemId, itemId), isNull(items.deletedAt)))
    .all();
  // A child can leave draft while its pack stays one: a draft-only token must not trash it
  // along with the pack (adversarial review 2026-12-09 #3).
  if (opts.draftOnly && children.some((c) => c.status !== 'draft')) {
    throw new CoreError('forbidden', msg('items.tokenDeleteDraftItems'));
  }
  db.transaction((tx) => {
    // A set's counted track comes back off the Track page (restore puts it back).
    if (before.role === 'pack') {
      takeBackSetTrack(tx as unknown as Db, ctx, itemId, localDay(now), messageText('items.setMovedToTrash'));
    }
    for (const row of [before, ...children]) {
      tx.update(items)
        .set({ deletedAt: now, version: row.version + 1 })
        .where(eq(items.id, row.id))
        .run();
      writeAudit(tx as unknown as Db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'delete',
        targetType: 'items',
        targetId: row.id,
      });
    }
  });
  reindexItems(db, [itemId, ...children.map((c) => c.id)]);
}

export function restoreItem(db: Db, ctx: Context, itemId: string): ItemView {
  const row = getItemRow(db, ctx.collectionId, itemId);
  if (row.deletedAt === null) return getItem(db, ctx.collectionId, itemId);
  if (row.partOfItemId) {
    const pack = getItemRow(db, ctx.collectionId, row.partOfItemId);
    if (pack.deletedAt !== null) {
      throw new CoreError('validation_failed', msg('items.restorePackBelongsFirst'), { packId: pack.id });
    }
  }
  const children = db
    .select()
    .from(items)
    .where(and(eq(items.partOfItemId, itemId), eq(items.deletedAt, row.deletedAt)))
    .all();
  // Links stay through the trash, but a car may have been put on another car meanwhile: a load
  // coming back onto it would make two levels, so it comes back off that car (§13 2026-12-11).
  const offCar = [row, ...children].filter((r) => {
    if (!r.mountedOnItemId) return false;
    const host = db.select({ on: items.mountedOnItemId }).from(items).where(eq(items.id, r.mountedOnItemId)).get();
    return !!host?.on;
  });
  db.transaction((tx) => {
    if (row.role === 'pack' && row.status === 'owned')
      sendSetTrack(tx as unknown as Db, ctx, itemId, localDay(Date.now()));
    for (const r of [row, ...children]) {
      tx.update(items)
        .set({ deletedAt: null, version: r.version + 1 })
        .where(eq(items.id, r.id))
        .run();
      writeAudit(tx as unknown as Db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'restore',
        targetType: 'items',
        targetId: r.id,
      });
    }
    // After the restore, from fresh rows, so each change gets its own version.
    for (const r of offCar)
      unlinkLoad(tx as unknown as Db, ctx, getItemRow(tx as unknown as Db, ctx.collectionId, r.id), Date.now());
  });
  reindexItems(db, [itemId, ...children.map((c) => c.id)]);
  return getItem(db, ctx.collectionId, itemId);
}
