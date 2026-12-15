// Track lots (roadmap 1.8): sectional track counted in pieces, not one item per piece.
//
//  - A lot is an item with tracking_mode = 'lot'. Its counts are ALWAYS the sum of its
//    track_movements; nothing else stores a count.
//  - Buckets: sealed (unopened packs), used_pack (opened, still in the pack), loose,
//    on_layout. Flags: none, for_sale, set_aside. A balance is per (bucket, flag).
//  - Movements are always in pieces. Packs are pieces / pieces_per_pack of the product.
//  - Rules: no bucket goes negative; sealed/used_pack only move whole packs; only some
//    reasons may bring pieces in from nowhere or send them out to nowhere.
//  - Opening a mixed pack (a Kato variety pack) takes packs out of `sealed` and puts the
//    contents into the loose bucket of each contained product's own lot, in one group.

import type { Db } from '@railtally/db';
import { items, newId, orderLines, orders, trackMovements } from '@railtally/db/schema';
import { MOVEMENT_REASONS, TRACK_BUCKETS, TRACK_FLAGS, type TrackBucket, type TrackFlag } from '@railtally/shared';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import { type Context, id } from '../common.ts';
import { CoreError } from '../errors.ts';
import { createItem, getItem, type ItemView } from '../items/service.ts';
import { type Message, msg } from '../messages.ts';
import { createProduct, getProduct, setProductContents } from '../products/service.ts';
import { isoDate, parseInput, text } from '../validation.ts';

export type MovementRow = typeof trackMovements.$inferSelect;
type Reason = (typeof MOVEMENT_REASONS)[number];

const WHOLE_PACK_BUCKETS: readonly TrackBucket[] = ['sealed', 'used_pack'];
/** Reasons that may bring pieces in (no `from`) or send them out (no `to`). */
const MAY_ARRIVE: readonly Reason[] = ['purchase', 'import', 'count_correction', 'open_pack'];
const MAY_LEAVE: readonly Reason[] = ['sell', 'damage', 'count_correction', 'open_pack'];

const Place = z.strictObject({ bucket: z.enum(TRACK_BUCKETS), flag: z.enum(TRACK_FLAGS).optional() });

const MovementInput = z
  .strictObject({
    occurredOn: isoDate,
    from: Place.nullable().optional(),
    to: Place.nullable().optional(),
    pieces: z.number().int().positive().max(1_000_000).optional(),
    packs: z.number().int().positive().max(100_000).optional(),
    reason: z.enum(MOVEMENT_REASONS),
    orderLineId: id.nullable().optional(),
    note: text(1000).nullable().optional(),
  })
  .refine((m) => (m.pieces === undefined) !== (m.packs === undefined), {
    message: 'give pieces or packs, not both',
    path: ['pieces'],
  });

const OpenPackInput = z.strictObject({
  occurredOn: isoDate,
  packs: z.number().int().positive().max(10_000).default(1),
  /** Where the packs come from: `sealed` (default) or `used_pack`. */
  fromBucket: z.enum(['sealed', 'used_pack']).optional(),
  note: text(1000).nullable().optional(),
});

export interface BalanceRow {
  bucket: TrackBucket;
  flag: TrackFlag;
  pieces: number;
  /** Whole packs plus leftover pieces, for display. */
  packs: number;
  extraPieces: number;
}

export interface TrackView {
  item: ItemView;
  piecesPerPack: number;
  /** A variety pack (its entry lists contents): counted in whole packs, shown as packs. */
  varietyPack: boolean;
  balance: BalanceRow[];
  totalPieces: number;
  movements: MovementRow[];
}

// --- Reading ------------------------------------------------------------------------

function piecesPerPack(db: Db, item: ItemView): number {
  return item.productId ? getProduct(db, item.collectionId, item.productId).piecesPerPack : 1;
}

function getLot(db: Db, collectionId: string, itemId: string): ItemView {
  const item = getItem(db, collectionId, itemId);
  if (item.deletedAt !== null) throw new CoreError('not_found', msg('track.itemTrash'), { itemId });
  if (item.trackingMode !== 'lot') {
    throw new CoreError('validation_failed', msg('track.itemCountedOneUnit'), {
      itemId,
    });
  }
  return item;
}

function movementsOf(db: Db, itemId: string): MovementRow[] {
  return db
    .select()
    .from(trackMovements)
    .where(eq(trackMovements.itemId, itemId))
    .orderBy(asc(trackMovements.occurredOn), asc(trackMovements.createdAt), asc(trackMovements.id))
    .all();
}

const key = (bucket: string, flag: string) => `${bucket}|${flag}`;

/** True when a sealed or opened-pack balance isn't a whole number of packs. */
function splitsPacks(balance: Map<string, number>, ppp: number): boolean {
  return [...balance.entries()].some(
    ([k, n]) => WHOLE_PACK_BUCKETS.includes(k.split('|')[0] as TrackBucket) && n % ppp !== 0,
  );
}

function balanceMap(movements: MovementRow[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of movements) {
    if (m.toBucket) out.set(key(m.toBucket, m.toFlag), (out.get(key(m.toBucket, m.toFlag)) ?? 0) + m.pieces);
    if (m.fromBucket) {
      out.set(key(m.fromBucket, m.fromFlag), (out.get(key(m.fromBucket, m.fromFlag)) ?? 0) - m.pieces);
    }
  }
  return out;
}

export function getTrackLot(db: Db, collectionId: string, itemId: string): TrackView {
  const item = getLot(db, collectionId, itemId);
  const ppp = piecesPerPack(db, item);
  const movements = movementsOf(db, itemId);
  const totals = balanceMap(movements);
  const balance: BalanceRow[] = [];
  for (const bucket of TRACK_BUCKETS) {
    for (const flag of TRACK_FLAGS) {
      const pieces = totals.get(key(bucket, flag)) ?? 0;
      if (pieces !== 0)
        balance.push({ bucket, flag, pieces, packs: Math.floor(pieces / ppp), extraPieces: pieces % ppp });
    }
  }
  return {
    item,
    piecesPerPack: ppp,
    varietyPack: item.productId ? getProduct(db, collectionId, item.productId).contents.length > 0 : false,
    balance,
    totalPieces: balance.reduce((a, b) => a + b.pieces, 0),
    movements,
  };
}

export interface TrackLotSummary {
  itemId: string;
  name: string | null;
  catalogNumber: string | null;
  piecesPerPack: number;
  varietyPack: boolean;
  /** Pieces per bucket (all flags together). */
  buckets: Record<TrackBucket, number>;
  forSalePieces: number;
  totalPieces: number;
}

/** Every live lot in the collection with its counts, for the track overview. */
export function listTrackLots(db: Db, collectionId: string): TrackLotSummary[] {
  const lots = db
    .select({ id: items.id, name: items.name, productId: items.productId })
    .from(items)
    .where(and(eq(items.collectionId, collectionId), eq(items.trackingMode, 'lot'), isNull(items.deletedAt)))
    .all();
  return lots
    .map((lot) => {
      const product = lot.productId ? getProduct(db, collectionId, lot.productId) : null;
      const totals = balanceMap(movementsOf(db, lot.id));
      const buckets = Object.fromEntries(TRACK_BUCKETS.map((b) => [b, 0])) as Record<TrackBucket, number>;
      let forSale = 0;
      for (const [k, pieces] of totals) {
        const [bucket, flag] = k.split('|') as [TrackBucket, TrackFlag];
        buckets[bucket] += pieces;
        if (flag === 'for_sale') forSale += pieces;
      }
      return {
        itemId: lot.id,
        name: lot.name ?? product?.name ?? null,
        catalogNumber: product?.catalogNumberRaw ?? null,
        piecesPerPack: product?.piecesPerPack ?? 1,
        varietyPack: (product?.contents.length ?? 0) > 0,
        buckets,
        forSalePieces: forSale,
        totalPieces: Object.values(buckets).reduce((a, b) => a + b, 0),
      };
    })
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', undefined, { numeric: true }));
}

// --- Writing ------------------------------------------------------------------------

interface PlannedMovement {
  itemId: string;
  occurredOn: string;
  from: { bucket: TrackBucket; flag: TrackFlag } | null;
  to: { bucket: TrackBucket; flag: TrackFlag } | null;
  pieces: number;
  reason: Reason;
  orderLineId?: string | null;
  /** Pieces that came in a set (their cost sits on the set). */
  fromSet?: boolean;
  note?: string | null;
}

function invalid(message: Message, field = 'pieces'): CoreError {
  return new CoreError('validation_failed', message, { fields: { [field]: [message.text] } });
}

/**
 * The rules one movement must follow on its own, whatever the balance: somewhere to come from or
 * go to (not the same place), a reason that lets pieces appear or vanish, whole packs in pack
 * buckets. Transfers check a file's movements with this too.
 */
export function checkMovementRules(m: Pick<PlannedMovement, 'from' | 'to' | 'pieces' | 'reason'>, ppp: number): void {
  if (!m.from && !m.to) throw invalid(msg('track.movementNeedsFromBucket'), 'from');
  if (m.from && m.to && m.from.bucket === m.to.bucket && m.from.flag === m.to.flag) {
    throw invalid(msg('track.fromSamePlace'), 'to');
  }
  if (!m.from && !MAY_ARRIVE.includes(m.reason)) {
    throw invalid(msg('track.cantAppear', { reason: m.reason }), 'from');
  }
  if (!m.to && !MAY_LEAVE.includes(m.reason)) {
    throw invalid(msg('track.cantVanish', { reason: m.reason }), 'to');
  }
  for (const place of [m.from, m.to]) {
    if (place && WHOLE_PACK_BUCKETS.includes(place.bucket) && m.pieces % ppp !== 0) {
      throw invalid(msg('track.wholePacks', { bucket: place.bucket.replace('_', ' '), count: ppp }));
    }
  }
}

/** Checks one movement against the lot's current balance (plus earlier movements in the same group). */
function checkMovement(m: PlannedMovement, ppp: number, balance: Map<string, number>): void {
  checkMovementRules(m, ppp);
  if (m.from) {
    const have = balance.get(key(m.from.bucket, m.from.flag)) ?? 0;
    if (have < m.pieces) {
      throw new CoreError(
        'validation_failed',
        msg('track.onlyPieces', { count: have, bucket: m.from.bucket.replace('_', ' ') }),
        {
          fields: { pieces: ['more than you have'] },
          available: have,
        },
      );
    }
    balance.set(key(m.from.bucket, m.from.flag), have - m.pieces);
  }
  if (m.to) balance.set(key(m.to.bucket, m.to.flag), (balance.get(key(m.to.bucket, m.to.flag)) ?? 0) + m.pieces);
}

function insertMovements(db: Db, ctx: Context, planned: PlannedMovement[]): MovementRow[] {
  const groupId = planned.length > 1 ? newId() : null;
  return db.transaction((tx) =>
    planned.map((m) => {
      const row = tx
        .insert(trackMovements)
        .values({
          collectionId: ctx.collectionId,
          itemId: m.itemId,
          occurredOn: m.occurredOn,
          fromBucket: m.from?.bucket ?? null,
          fromFlag: m.from?.flag ?? 'none',
          toBucket: m.to?.bucket ?? null,
          toFlag: m.to?.flag ?? 'none',
          pieces: m.pieces,
          reason: m.reason,
          orderLineId: m.orderLineId ?? null,
          groupId,
          fromSet: m.fromSet ?? false,
          note: m.note ?? null,
          createdBy: ctx.actor.userId ?? null,
        })
        .returning()
        .get();
      writeAudit(tx as unknown as Db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'create',
        targetType: 'track_movements',
        targetId: row.id,
        changes: {
          item: [null, m.itemId],
          pieces: [null, m.pieces],
          from: [null, m.from ? key(m.from.bucket, m.from.flag) : null],
          to: [null, m.to ? key(m.to.bucket, m.to.flag) : null],
        },
      });
      return row;
    }),
  );
}

/** Records one movement (a purchase, moving pieces onto the layout, a sale…). */
/**
 * `fromSale`: only the sale code (orders) writes movements linked to a sale's line: they're how a
 * cancelled or deleted sale finds its pieces again (Codex review of 580d90e).
 */
export function recordTrackMovement(
  db: Db,
  ctx: Context,
  itemId: string,
  input: unknown,
  opts: { fromSale?: boolean } = {},
): TrackView {
  const data = parseInput(MovementInput, input);
  const item = getLot(db, ctx.collectionId, itemId);
  const ppp = piecesPerPack(db, item);
  const place = (p: z.infer<typeof Place> | null | undefined) =>
    p ? { bucket: p.bucket, flag: p.flag ?? 'none' } : null;
  const planned: PlannedMovement = {
    itemId,
    occurredOn: data.occurredOn,
    from: place(data.from),
    to: place(data.to),
    pieces: data.pieces ?? (data.packs as number) * ppp,
    reason: data.reason,
    orderLineId: data.orderLineId,
    note: data.note,
  };
  if (data.orderLineId) {
    const line = db
      .select({ id: orderLines.id, direction: orders.direction })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(and(eq(orderLines.id, data.orderLineId), eq(orderLines.collectionId, ctx.collectionId)))
      .get();
    if (!line) throw invalid(msg('track.suchOrderLineCollection'), 'orderLineId');
    if (line.direction === 'sale' && !opts.fromSale) throw invalid(msg('track.saleLineOwnMovements'), 'orderLineId');
    // A purchase line's pieces come and go with its order (syncOrderTrack).
    if (line.direction === 'purchase') throw invalid(msg('track.purchaseLineOwnMovements'), 'orderLineId');
  }
  checkMovement(planned, ppp, balanceMap(movementsOf(db, itemId)));
  insertMovements(db, ctx, [planned]);
  return getTrackLot(db, ctx.collectionId, itemId);
}

/** The live lot item for a product, creating one (owned, empty) if there is none. */
function liveLotOf(db: Db, ctx: Context, productId: string): ItemView | null {
  const existing = db
    .select({ id: items.id })
    .from(items)
    .where(
      and(
        eq(items.collectionId, ctx.collectionId),
        eq(items.productId, productId),
        eq(items.trackingMode, 'lot'),
        isNull(items.deletedAt),
      ),
    )
    .orderBy(asc(items.createdAt))
    .get();
  return existing ? getItem(db, ctx.collectionId, existing.id) : null;
}

function lotForProduct(db: Db, ctx: Context, productId: string): ItemView {
  const existing = db
    .select({ id: items.id })
    .from(items)
    .where(
      and(
        eq(items.collectionId, ctx.collectionId),
        eq(items.productId, productId),
        eq(items.trackingMode, 'lot'),
        isNull(items.deletedAt),
      ),
    )
    .orderBy(asc(items.createdAt))
    .get();
  if (existing) return getItem(db, ctx.collectionId, existing.id);
  return createItem(db, ctx, { productId, trackingMode: 'lot' });
}

const TrackLotInput = z.union([
  z.strictObject({ productId: id }),
  z.strictObject({
    /** A new catalog entry (track): its fields, as for createProduct. */
    product: z.record(z.string(), z.unknown()),
    /** A variety pack's contents, as for setProductContents. */
    contents: z.array(z.unknown()).max(200).optional(),
  }),
]);

/**
 * The counted-track lot for a catalog entry (§13 2026-12-11, T6): the one already there, or a
 * new one. Given a new entry instead, the entry, its contents and the lot are made together, so
 * a failed step leaves nothing behind (Codex review of e3d4e64). `created` says whether the lot
 * is new: an order form that is cancelled may only clean up lots it made.
 */
export function trackLotFor(db: Db, ctx: Context, input: unknown): { lot: ItemView; created: boolean } {
  const data = parseInput(TrackLotInput, input);
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    let productId: string;
    if ('productId' in data) {
      productId = data.productId;
      if (getProduct(t, ctx.collectionId, productId).category !== 'track') {
        throw new CoreError('validation_failed', msg('track.notTrackEntry'), { fields: { productId: ['not track'] } });
      }
    } else {
      productId = createProduct(t, ctx, { ...data.product, category: 'track' }).product.id;
      if (data.contents && data.contents.length > 0) setProductContents(t, ctx, productId, data.contents);
    }
    const before = liveLotOf(t, ctx, productId);
    return { lot: before ?? lotForProduct(t, ctx, productId), created: before === null };
  });
}

/**
 * Adds pieces that arrived some other way (track in a starter set) to the loose bucket of
 * the product's lot, creating the lot if needed.
 */
export function addPiecesToLot(
  db: Db,
  ctx: Context,
  productId: string,
  m: { pieces: number; occurredOn: string; note?: string | null; fromSet?: boolean },
): void {
  const lot = lotForProduct(db, ctx, productId);
  insertMovements(db, ctx, [
    {
      itemId: lot.id,
      occurredOn: m.occurredOn,
      from: null,
      to: { bucket: 'loose', flag: 'none' },
      pieces: m.pieces,
      reason: 'purchase',
      fromSet: m.fromSet ?? false,
      note: m.note ?? null,
    },
  ]);
}

/**
 * Takes up to `pieces` loose pieces back out of the product's lot (a set added by mistake,
 * or moved to the trash), as a count correction. Pieces already installed, flagged or in
 * packs are left alone. Returns how many came out.
 */
export function removeLoosePieces(
  db: Db,
  ctx: Context,
  productId: string,
  m: { pieces: number; occurredOn: string; note?: string | null; fromSet?: boolean },
): number {
  const lot = db
    .select({ id: items.id })
    .from(items)
    .where(
      and(
        eq(items.collectionId, ctx.collectionId),
        eq(items.productId, productId),
        eq(items.trackingMode, 'lot'),
        isNull(items.deletedAt),
      ),
    )
    .orderBy(asc(items.createdAt))
    .get();
  if (!lot) return 0;
  const loose = balanceMap(movementsOf(db, lot.id)).get(key('loose', 'none')) ?? 0;
  const take = Math.min(loose, m.pieces);
  if (take <= 0) return 0;
  insertMovements(db, ctx, [
    {
      itemId: lot.id,
      occurredOn: m.occurredOn,
      from: { bucket: 'loose', flag: 'none' },
      to: null,
      pieces: take,
      reason: 'count_correction',
      // A set's pieces taken back change with the set, never by Undo here (pre-beta review 7b).
      fromSet: m.fromSet ?? false,
      note: m.note ?? null,
    },
  ]);
  return take;
}

/**
 * Opens packs. A plain pack's pieces go to its own loose bucket. A mixed pack (its product
 * has contents) leaves this lot and its contents arrive loose in each contained product's
 * lot, created if needed. Returns every lot that changed.
 */
export function openTrackPacks(db: Db, ctx: Context, itemId: string, input: unknown): TrackView[] {
  const data = parseInput(OpenPackInput, input);
  const item = getLot(db, ctx.collectionId, itemId);
  const ppp = piecesPerPack(db, item);
  const fromBucket = data.fromBucket ?? 'sealed';
  const contents = item.productId ? getProduct(db, ctx.collectionId, item.productId).contents : [];
  const pieces = data.packs * ppp;
  const base = { occurredOn: data.occurredOn, reason: 'open_pack' as const, note: data.note };

  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const planned: PlannedMovement[] = [];
    if (contents.length === 0) {
      planned.push({
        ...base,
        itemId,
        from: { bucket: fromBucket, flag: 'none' },
        to: { bucket: 'loose', flag: 'none' },
        pieces,
      });
    } else {
      planned.push({ ...base, itemId, from: { bucket: fromBucket, flag: 'none' }, to: null, pieces });
      for (const c of contents) {
        const child = lotForProduct(t, ctx, c.childProductId);
        planned.push({
          ...base,
          itemId: child.id,
          from: null,
          to: { bucket: 'loose', flag: 'none' },
          // product_contents.quantity is pieces of the child per parent pack.
          pieces: c.quantity * data.packs,
        });
      }
    }
    // Check every movement against its own lot's balance before writing any.
    const balances = new Map<string, Map<string, number>>();
    for (const m of planned) {
      if (!balances.has(m.itemId)) balances.set(m.itemId, balanceMap(movementsOf(t, m.itemId)));
      const lot = getItem(t, ctx.collectionId, m.itemId);
      checkMovement(m, piecesPerPack(t, lot), balances.get(m.itemId) as Map<string, number>);
    }
    insertMovements(t, ctx, planned);
    return [...new Set(planned.map((m) => m.itemId))].map((id) => getTrackLot(t, ctx.collectionId, id));
  });
}

/**
 * Undo (parking lot, 2026-11-27): removes the most recently recorded movement of a lot, so a
 * typo doesn't need a count correction. Only the latest entry, one step at a time:
 *  - an opened mixed pack is one entry across several lots; it can be undone only while it
 *    is still the latest entry in each of them;
 *  - pieces that came from a set are changed through the set, not here;
 *  - like recording, it refuses if a count would end up below zero.
 * The audit log keeps a record of what was removed.
 */
export function undoLastMovement(db: Db, ctx: Context, itemId: string): TrackView {
  getLot(db, ctx.collectionId, itemId);
  const latest = (lotId: string) =>
    db
      .select()
      .from(trackMovements)
      .where(eq(trackMovements.itemId, lotId))
      .orderBy(desc(trackMovements.createdAt), desc(trackMovements.id))
      .get();
  const last = latest(itemId);
  if (!last) throw invalid(msg('track.thereNothingUndo'));
  // Anything a sale wrote (selling the pieces, or putting them back when the sale was deleted)
  // changes with the sale: undoing one half here would count the pieces twice when the sale
  // is restored (L2 review B6).
  if (last.orderLineId) {
    const direction = db
      .select({ direction: orders.direction })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(eq(orderLines.id, last.orderLineId))
      .get()?.direction;
    throw invalid(msg(direction === 'purchase' ? 'track.theseCameWithOrder' : 'track.thesePiecesWereSold'));
  }
  if (last.fromSet) {
    throw invalid(msg('track.thesePiecesCameFrom'));
  }
  const group = last.groupId
    ? db.select().from(trackMovements).where(eq(trackMovements.groupId, last.groupId)).all()
    : [last];
  for (const m of group) {
    if (latest(m.itemId)?.id !== m.id) {
      throw invalid(msg('track.somethingWasRecordedAfter'));
    }
  }
  const gone = new Set(group.map((m) => m.id));
  // Same rule as recording: the resulting counts may not go below zero, and sealed and opened
  // packs stay whole for today's pack size (it may have changed since; Codex review of fe176b8).
  for (const lotId of new Set(group.map((m) => m.itemId))) {
    const after = balanceMap(movementsOf(db, lotId).filter((m) => !gone.has(m.id)));
    if ([...after.values()].some((n) => n < 0)) {
      throw invalid(msg('track.laterEntriesUseThese'));
    }
    if (splitsPacks(after, piecesPerPack(db, getItem(db, ctx.collectionId, lotId)))) {
      throw invalid(msg('track.undoSplitsPacks'));
    }
  }
  db.transaction((tx) => {
    for (const m of group) {
      tx.delete(trackMovements).where(eq(trackMovements.id, m.id)).run();
      writeAudit(tx as unknown as Db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'delete',
        targetType: 'track_movements',
        targetId: m.id,
        changes: {
          item: [m.itemId, null],
          pieces: [m.pieces, null],
          reason: [m.reason, null],
          occurredOn: [m.occurredOn, null],
        },
      });
    }
  });
  return getTrackLot(db, ctx.collectionId, itemId);
}

/**
 * Counted track bought on a purchase order (§13 2026-12-11, T3): each lot line brings
 * quantity × pieces per pack into Sealed while its order is complete and not in the trash, as
 * one `purchase` movement linked to the line and dated with the order. Anything else (open,
 * cancelled, draft, trashed, the line removed) takes them back. Run inside the order's
 * transaction after every change to it; `alsoLots` are lots whose lines were just removed.
 * Refused when the pieces taken back were already opened, laid or sold.
 */
export function syncOrderTrack(db: Db, ctx: Context, orderId: string, alsoLots: string[] = []): void {
  const order = db.select().from(orders).where(eq(orders.id, orderId)).get();
  const touched = new Set(alsoLots);
  if (order && order.direction === 'purchase') {
    const counts = order.status === 'complete' && order.deletedAt === null;
    const lines = db
      .select({
        id: orderLines.id,
        itemId: orderLines.itemId,
        quantity: orderLines.quantity,
        arrivesLoose: orderLines.arrivesLoose,
      })
      .from(orderLines)
      .innerJoin(items, eq(items.id, orderLines.itemId))
      // Lines made before this rule (migration 0032) leave track to what was recorded by hand.
      .where(and(eq(orderLines.orderId, orderId), eq(items.trackingMode, 'lot'), eq(orderLines.addsTrack, true)))
      .all();
    for (const line of lines) {
      const lotId = line.itemId as string;
      // Packs arrive sealed; a show lot's loose pieces arrive loose (T4).
      const bucket: TrackBucket = line.arrivesLoose ? 'loose' : 'sealed';
      const want = !counts
        ? 0
        : line.arrivesLoose
          ? line.quantity
          : line.quantity * piecesPerPack(db, getItem(db, ctx.collectionId, lotId));
      const have = db
        .select()
        .from(trackMovements)
        .where(
          and(
            eq(trackMovements.orderLineId, line.id),
            eq(trackMovements.itemId, lotId),
            eq(trackMovements.reason, 'purchase'),
            isNull(trackMovements.fromBucket),
          ),
        )
        .all();
      const same =
        want === 0
          ? have.length === 0
          : have.length === 1 &&
            have[0]?.pieces === want &&
            have[0]?.toBucket === bucket &&
            have[0]?.occurredOn === order.orderedOn;
      if (same) continue;
      const only = have.length === 1 ? have[0] : undefined;
      if (only && want > 0) {
        // Corrected in place, keeping its id and when it was recorded: a new entry would count
        // as the latest one and block Undo on what was really recorded later (review C4).
        const changes: Record<string, [unknown, unknown]> = {};
        if (only.pieces !== want) changes.pieces = [only.pieces, want];
        if (only.toBucket !== bucket) changes.toBucket = [only.toBucket, bucket];
        if (only.toFlag !== 'none') changes.toFlag = [only.toFlag, 'none'];
        if (only.occurredOn !== order.orderedOn) changes.occurredOn = [only.occurredOn, order.orderedOn];
        db.update(trackMovements)
          .set({ pieces: want, toBucket: bucket, toFlag: 'none', occurredOn: order.orderedOn })
          .where(eq(trackMovements.id, only.id))
          .run();
        writeAudit(db, {
          collectionId: ctx.collectionId,
          actor: ctx.actor,
          action: 'update',
          targetType: 'track_movements',
          targetId: only.id,
          changes,
        });
        touched.add(lotId);
        continue;
      }
      takeBack(db, ctx, have);
      if (want > 0) {
        insertMovements(db, ctx, [
          {
            itemId: lotId,
            occurredOn: order.orderedOn,
            from: null,
            to: { bucket, flag: 'none' },
            pieces: want,
            reason: 'purchase',
            orderLineId: line.id,
          },
        ]);
      }
      touched.add(lotId);
    }
  }
  for (const lotId of touched) {
    const balance = balanceMap(movementsOf(db, lotId));
    if (
      [...balance.values()].some((n) => n < 0) ||
      splitsPacks(balance, piecesPerPack(db, getItem(db, ctx.collectionId, lotId)))
    ) {
      throw invalid(msg('track.orderPiecesInUse'), 'status');
    }
  }
}

/** Deletes an order line's own purchase movements (the line is going); returns their lots. */
export function dropOrderLineTrack(db: Db, ctx: Context, lineIds: string[]): string[] {
  if (lineIds.length === 0) return [];
  // Only what syncOrderTrack wrote: the line's own lot, on a line that adds track.
  const rows = db
    .select({ m: trackMovements })
    .from(trackMovements)
    .innerJoin(
      orderLines,
      and(
        eq(orderLines.id, trackMovements.orderLineId),
        eq(orderLines.itemId, trackMovements.itemId),
        eq(orderLines.addsTrack, true),
      ),
    )
    .where(
      and(
        inArray(trackMovements.orderLineId, lineIds),
        eq(trackMovements.reason, 'purchase'),
        isNull(trackMovements.fromBucket),
      ),
    )
    .all()
    .map((r) => r.m);
  takeBack(db, ctx, rows);
  // A line from before (adds_track 0) may be named by entries recorded by hand (a purchase, a
  // count correction, a move): they stay, unlinked, so the line can go (reviews of 506b1d9 and
  // 58dbeca).
  const legacy = db
    .select({ id: orderLines.id })
    .from(orderLines)
    .where(and(inArray(orderLines.id, lineIds), eq(orderLines.addsTrack, false)))
    .all()
    .map((l) => l.id);
  if (legacy.length > 0) {
    const kept = db
      .select({ id: trackMovements.id, orderLineId: trackMovements.orderLineId })
      .from(trackMovements)
      // Any entry recorded by hand that names the line: the order never managed them.
      .where(inArray(trackMovements.orderLineId, legacy))
      .all();
    for (const m of kept) {
      db.update(trackMovements).set({ orderLineId: null }).where(eq(trackMovements.id, m.id)).run();
      writeAudit(db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'track_movements',
        targetId: m.id,
        changes: { orderLineId: [m.orderLineId, null] },
      });
    }
  }
  return [...new Set(rows.map((r) => r.itemId))];
}

function takeBack(db: Db, ctx: Context, rows: MovementRow[]): void {
  for (const m of rows) {
    db.delete(trackMovements).where(eq(trackMovements.id, m.id)).run();
    writeAudit(db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'delete',
      targetType: 'track_movements',
      targetId: m.id,
      changes: { item: [m.itemId, null], pieces: [m.pieces, null], reason: [m.reason, null] },
    });
  }
}
