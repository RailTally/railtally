// Carries out an import plan in one transaction, and undoes it (roadmap 1.28).
//
//  - New list entries, products, items and orders are created through the normal core
//    services (same validation and audit as typing them in).
//  - Costs (decided 2026-11-26, replacing the 2026-11-24 "opening balance" order): rows that
//    aren't preorders keep the sheet's cost as the item's own price paid, with the date
//    bought when the sheet has one; no order is made, so the Orders screen only lists real
//    purchases. Preorder rows go on one order per seller + order number, with each row's
//    deposit as a payment for its own item (2026-12-03), so each item shows its own balance.
//    When an open order with that seller and number is already there (another sheet of the same
//    workbook imported earlier, or one typed in), the rows join it instead (2026-12-08); the
//    lines and deposits added to it are recorded, and undo takes exactly those off again.
//  - Every created record is listed in import_batch_rows with its sheet and row, which is
//    what undo uses and what answers "which spreadsheet row made this?".
//  - Undo trashes what the import created (newest first), except what has been used since
//    outside the import (decided 2026-11-27): an item on one of your own orders or sales, a
//    catalog entry your own items use, an import order you've added your own items to (and,
//    to keep things whole, a kept item's set and a kept order's items). Those stay, and the
//    undo screen lists them before you confirm (previewUndoImport). A list entry is only
//    removed if nothing that stays uses it.
//  - Clearing history (decided 2026-11-26) forgets undone and failed imports, so fix-the-sheet,
//    undo, re-import cycles don't pile up. Applied imports stay: undo needs their record.

import type { Db } from '@railtally/db';
import {
  importBatches,
  importBatchRows,
  importMappings,
  items,
  modifications,
  orderLines,
  orders,
  payments,
  productContents,
  productIdentifiers,
  products,
  seriesEntryProducts,
  setTrackLines,
  trackMovements,
} from '@railtally/db/schema';
import { and, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { barcodeKind } from '../items/barcodes.ts';
import { hasEquipmentDetails } from '../items/schemas.ts';
import { createItem, deleteItem } from '../items/service.ts';
import { restoreJmriOpsImport } from '../jmri/ops-import.ts';
import { restoreJmriRosterImport } from '../jmri/roster-import.ts';
import { msg, messageText as T } from '../messages.ts';
import { normalizeIdentifier, normalizeName } from '../normalize.ts';
import {
  addPayment,
  appendOrderLines,
  createOrder,
  deleteOrder,
  removeOrderLines,
  removePayment,
  type TotalsMoved,
} from '../orders/service.ts';
import { addIdentifier, createProduct, deleteProduct, removeIdentifier } from '../products/service.ts';
import { referencingColumns } from '../reference/foreign-keys.ts';
import { isReferenceKind, kindDef, type ReferenceKind } from '../reference/registry.ts';
import { createReference, deleteReference, getReference } from '../reference/service.ts';
import { reindexItems } from '../search.ts';
import { type CellValue, headerFingerprint, type ImportMappingConfig } from './mapping.ts';
import { type ImportPlan, openOrderFor, orderGroupKey, planImport, type RefPick } from './plan.ts';
import { type ApplyRequest, replayedImport } from './request.ts';
import { applySeriesRows, planSeriesUndo, type SeriesPlaced, type SeriesUndoPlan, undoSeriesRows } from './series.ts';
import { changedSinceKept, jmriChangedSince } from './undo-guard.ts';
import { previewUndoUpdate, undoUpdate } from './update.ts';

export type BatchRow = typeof importBatches.$inferSelect;

/** Extra fields a new list entry needs when the sheet only gives a name. */
const NEW_DEFAULTS: Partial<Record<ReferenceKind, Record<string, unknown>>> = {
  road_name: { kind: 'regional' },
  retailer: { kind: 'store' },
  location: { kind: 'storage' },
};

export interface ApplyInput {
  sheet: { name: string; rows: CellValue[][] };
  mapping: unknown;
  sourceKind: 'xlsx' | 'csv';
  sourceFilename?: string | null;
  sourceAttachmentId?: string | null;
  /**
   * The request's id (a UUID the browser picks for one preview) and a fingerprint of what it
   * asked for: sent again after its reply was lost, the first import is returned instead of
   * importing everything twice (Codex adversarial review 2026-12-09, batch 4).
   */
  request?: ApplyRequest;
}

/** A list entry the import added, so the screen can offer to finish filling it in. */
export interface CreatedReference {
  kind: ReferenceKind;
  id: string;
  name: string;
}

export function applyImport(
  db: Db,
  ctx: Context,
  input: ApplyInput,
): { batch: BatchRow; plan: ImportPlan; createdReferences: CreatedReference[] } {
  const createdReferences: CreatedReference[] = [];
  const again = replayedImport(db, ctx.collectionId, input.request);
  if (again) {
    // The same answer as the first time: the list entries it made, from its own record (the plan
    // is worked out again, so it shows what's there now; Antigravity review of 592bffc).
    for (const r of db
      .select({ type: importBatchRows.targetType, id: importBatchRows.targetId })
      .from(importBatchRows)
      .where(and(eq(importBatchRows.batchId, again.id), eq(importBatchRows.action, 'created')))
      .orderBy(importBatchRows.id)
      .all()) {
      if (!isReferenceKind(r.type)) continue;
      // Gone for good since (emptied from the trash), or in the trash: left out.
      let ref: ReturnType<typeof getReference> | null = null;
      try {
        ref = getReference(db, ctx.collectionId, r.type, r.id);
      } catch {
        ref = null;
      }
      if (ref && ref.deletedAt === null) createdReferences.push({ kind: r.type, id: r.id, name: ref.name });
    }
    return { batch: again, plan: planImport(db, ctx.collectionId, input.sheet, input.mapping), createdReferences };
  }
  const plan = planImport(db, ctx.collectionId, input.sheet, input.mapping);
  const mapping = input.mapping as ImportMappingConfig;
  const live = plan.rows.filter((r) => !r.skip);
  if (live.length === 0) throw new CoreError('validation_failed', msg('import.nothingImportEveryRow'));
  const today = new Date().toISOString().slice(0, 10);

  const batchId = db.transaction((tx) => {
    const t = tx as unknown as Db;
    let mappingId: string | null = null;
    if (mapping.saveAs) {
      mappingId = t
        .insert(importMappings)
        .values({
          collectionId: ctx.collectionId,
          name: mapping.saveAs,
          sourceKind: input.sourceKind,
          sheetName: input.sheet.name,
          headerFingerprint: headerFingerprint(plan.headers.map((h) => h.header)),
          // Unticked rows belong to this file only, not to the layout being saved.
          config: { ...mapping, skipRows: undefined } as unknown as Record<string, unknown>,
          createdBy: ctx.actor.userId ?? null,
        })
        .returning()
        .get().id;
    }
    const batch = t
      .insert(importBatches)
      .values({
        collectionId: ctx.collectionId,
        sourceKind: input.sourceKind,
        sourceFilename: input.sourceFilename ?? null,
        sourceAttachmentId: input.sourceAttachmentId ?? null,
        mappingId,
        status: 'applied',
        appliedAt: Date.now(),
        createdBy: ctx.actor.userId ?? null,
        requestId: input.request?.id ?? null,
        summary: {
          ...(input.request ? { requestFingerprint: input.request.fingerprint } : {}),
          sheet: plan.sheet,
          ...plan.counts,
          totalCostMinor: plan.totalCostMinor,
          currency: plan.currency,
          newReferences: plan.newReferences.length,
          // Every payment this import makes is in its row record (batches before 2026-12-09
          // recorded only those on orders they joined; undo falls back to the time for those).
          paymentsRecorded: true,
        },
      })
      .returning()
      .get();
    const record = (targetType: string, targetId: string, row: number | null) =>
      t
        .insert(importBatchRows)
        .values({ batchId: batch.id, targetType, targetId, action: 'created', sourceSheet: plan.sheet, sourceRow: row })
        .run();

    // 1. List entries the sheet mentions but the collection doesn't have yet.
    const created = new Map<string, string>(); // `${kind}:${name}` → id
    const pick = (kind: ReferenceKind, p: RefPick, row: number, scope: Record<string, unknown> = {}): string | null => {
      if (!p) return null;
      if ('id' in p) return p.id;
      // Same normalising as planImport and the unique name_norm index: "Micro-Trains" and
      // "Micro Trains" are one entry, created once (L2 review C5).
      const key = `${kind}:${normalizeName(p.new)}:${JSON.stringify(scope)}`;
      const existing = created.get(key);
      if (existing) return existing;
      const ref = createReference(t, ctx, kind, { name: p.new, ...NEW_DEFAULTS[kind], ...p.extra, ...scope });
      created.set(key, ref.id);
      createdReferences.push({ kind, id: ref.id, name: p.new });
      record(kind, ref.id, row);
      return ref.id;
    };

    // 2. Products (one per maker + catalog number), then items.
    const products = new Map<string, string>();
    const itemByRow = new Map<number, string>();
    const productByRow = new Map<number, string>();
    for (const r of live) {
      const manufacturerId = pick('manufacturer', r.manufacturer, r.row);
      const roadNameId = pick('road_name', r.roadName, r.row);
      let productId = r.existingProductId ?? products.get(r.productKey) ?? null;
      if (!productId) {
        const productLineId =
          r.productLineId ??
          (r.productLine && manufacturerId
            ? pick('product_line', { new: r.productLine }, r.row, { manufacturerId })
            : null);
        const carTypeId = pick('car_type', r.carType, r.row);
        productId = createProduct(t, ctx, {
          category: r.category,
          name: r.productName,
          manufacturerId,
          productLineId,
          catalogNumber: r.catalogNumber,
          scaleId: r.scaleId,
          carTypeId,
          factoryRoadNameId: roadNameId,
          factoryRoadNumber: r.roadNumber,
          factoryReportingMark: r.reportingMark,
        }).product.id;
        products.set(r.productKey, productId);
        record('product', productId, r.row);
      }
      const equipment = hasEquipmentDetails(r.category)
        ? Object.fromEntries(
            Object.entries({
              carTypeId: r.category === 'rolling_stock' ? pick('car_type', r.carType, r.row) : null,
              axleLengthId: pick('axle_length', r.axleLength, r.row),
              wheelTypeId: pick('wheel_type', r.wheelType, r.row),
              wheelDiameterIn: r.wheelDiameter,
              resistorWheels: r.resistorWheels,
              capacity: r.capacity,
              capacityUnit: r.capacity !== null ? 'lb' : null,
              weightG: r.weightG,
              lengthScaleFt: r.lengthScaleFt,
              couplerTypeId: pick('coupler_type', r.couplerType, r.row),
            }).filter(([, v]) => v !== null),
          )
        : undefined;
      const item = createItem(t, ctx, {
        productId,
        status: r.status,
        ...(r.status === 'draft' ? { draftSource: 'import' } : {}),
        deliveredRoadNameId: roadNameId,
        deliveredRoadNumber: r.roadNumber,
        deliveredReportingMark: r.reportingMark,
        currentRoadNameId: roadNameId,
        currentRoadNumber: r.roadNumber,
        currentReportingMark: r.reportingMark,
        acquisitionType: r.costMinor === 0 ? 'gift' : 'purchase',
        costStatus: r.costMinor === 0 ? 'gift' : r.costMinor === null ? 'unknown' : 'paid',
        ...(r.status !== 'preordered' && r.costMinor
          ? { pricePaid: { amountMinor: r.costMinor, currency: plan.currency } }
          : {}),
        ...(r.acquiredOn && r.status !== 'preordered' ? { acquired: { on: r.acquiredOn, precision: 'day' } } : {}),
        ...(r.eta && r.status === 'preordered' ? { eta: { on: `${r.eta.slice(0, 7)}-01`, precision: 'month' } } : {}),
        ...(r.notes ? { notes: r.notes } : {}),
        ...(r.serialNumber ? { serialNumber: r.serialNumber } : {}),
        ...(r.location ? { locationId: pick('location', r.location, r.row) } : {}),
        ...(equipment && Object.keys(equipment).length ? { equipment } : {}),
        ...(r.category === 'locomotive' && r.dccStatus ? { locomotive: { dccStatus: r.dccStatus } } : {}),
        ...(r.tags.length ? { tagIds: r.tags.map((tag) => pick('tag', tag, r.row) as string) } : {}),
      });
      itemByRow.set(r.row, item.id);
      productByRow.set(r.row, productId);
      record('item', item.id, r.row);
      // The Barcode column goes straight onto the catalog entry, like typing it there: a sheet is
      // the user's own records, not a box scanned at a show (decided 2026-12-17). A code added to
      // an entry that was already there is recorded, so undo takes off just that code.
      for (const code of r.barcodes) {
        const kind = barcodeKind(code);
        const norm = normalizeIdentifier(kind, code);
        const had =
          norm !== null &&
          t
            .select({ id: productIdentifiers.id })
            .from(productIdentifiers)
            .where(
              and(
                eq(productIdentifiers.productId, productId),
                eq(productIdentifiers.kind, kind),
                eq(productIdentifiers.valueNorm, norm),
              ),
            )
            .get() !== undefined;
        const { identifier } = addIdentifier(t, ctx, productId, { kind, value: code });
        if (!had && r.existingProductId) record('product_identifier', identifier.id, r.row);
      }
    }

    // 2b. Series places (the Series / Series # columns).
    const seriesPlaced = applySeriesRows(t, ctx, live, productByRow, (p, row) => pick('series', p, row), record);

    // 3. Orders: one per seller + order number for preorders.
    /** Orders this import joined, and which of their totals it moved (undo moves those back). */
    const joinedOrders: Record<string, TotalsMoved> = {};
    const groups = new Map<string, typeof live>();
    for (const r of live) {
      if (r.costMinor === null || r.costMinor === 0 || r.status !== 'preordered') continue;
      const key = orderGroupKey(r);
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    for (const rows of groups.values()) {
      const first = rows[0];
      const retailerId = first ? pick('retailer', first.vendor, first.row) : null;
      const joined = retailerId
        ? openOrderFor(t, ctx.collectionId, retailerId, first?.orderNumber, plan.currency)
        : null;
      if (joined) {
        const itemOf = (r: (typeof rows)[number]) => itemByRow.get(r.row) as string;
        const appended = appendOrderLines(
          t,
          ctx,
          joined,
          rows.map((r) => ({ itemId: itemOf(r), priceMinor: r.costMinor ?? 0 })),
        );
        let view = appended.order;
        joinedOrders[joined] = appended.moved;
        const lineOf = new Map(view.lines.map((l) => [l.itemId, l.id]));
        for (const r of rows) {
          const lineId = lineOf.get(itemOf(r));
          if (lineId) record('order_line', lineId, r.row);
        }
        for (const r of rows) {
          if (!r.depositMinor) continue;
          const before = new Set(view.payments.map((p) => p.id));
          view = addPayment(t, ctx, joined, {
            kind: 'deposit',
            paidOn: today,
            amountMinor: r.depositMinor,
            orderLineId: lineOf.get(itemOf(r)) ?? null,
          });
          const added = view.payments.find((p) => !before.has(p.id));
          if (added) record('payment', added.id, r.row);
        }
        continue;
      }
      const lines = rows.map((r) => ({
        kind: 'item' as const,
        itemId: itemByRow.get(r.row),
        quantity: 1,
        unitPriceMinor: r.costMinor ?? 0,
        lineTotalMinor: r.costMinor ?? 0,
      }));
      const total = lines.reduce((a, l) => a + l.lineTotalMinor, 0);
      const order = createOrder(t, ctx, {
        orderedOn: today,
        currency: plan.currency,
        status: 'open',
        retailerId,
        orderNumber: first?.orderNumber ?? null,
        subtotalMinor: total,
        totalMinor: total,
        notes: T('import.preorderImported', {
          file: input.sourceFilename ?? T('import.aSpreadsheet'),
          sheet: plan.sheet,
        }),
        lines,
      });
      record('order', order.id, first?.row ?? null);
      // Each row's deposit is for its own item, so every item shows what's still owed on it.
      const lineOf = new Map(order.lines.map((l) => [l.itemId, l.id]));
      for (const r of rows) {
        if (!r.depositMinor) continue;
        const before = new Set(
          t
            .select({ id: payments.id })
            .from(payments)
            .where(eq(payments.orderId, order.id))
            .all()
            .map((p) => p.id),
        );
        const view = addPayment(t, ctx, order.id, {
          kind: 'deposit',
          paidOn: today,
          amountMinor: r.depositMinor,
          orderLineId: lineOf.get(itemByRow.get(r.row) ?? null) ?? null,
        });
        // Recorded, so undo can tell it from a payment you add later (Codex adversarial review
        // 2026-12-09, batch 4).
        const added = view.payments.find((p) => !before.has(p.id));
        if (added) record('payment', added.id, r.row);
      }
    }
    const hasJoined = Object.keys(joinedOrders).length > 0;
    const hasPlaced = Object.keys(seriesPlaced).length > 0;
    if (hasJoined || hasPlaced) {
      t.update(importBatches)
        .set({
          summary: {
            ...batch.summary,
            ...(hasJoined ? { joinedOrders } : {}),
            ...(hasPlaced ? { seriesPlaced } : {}),
          },
        })
        .where(eq(importBatches.id, batch.id))
        .run();
    }
    return batch.id;
  });
  reindexItems(
    db,
    db
      .select({ id: importBatchRows.targetId })
      .from(importBatchRows)
      .where(and(eq(importBatchRows.batchId, batchId), eq(importBatchRows.targetType, 'item')))
      .all()
      .map((r) => r.id),
  );
  return { batch: getImportBatch(db, ctx.collectionId, batchId), plan, createdReferences };
}

export function getImportBatch(db: Db, collectionId: string, batchId: string): BatchRow {
  const row = db
    .select()
    .from(importBatches)
    .where(and(eq(importBatches.id, batchId), eq(importBatches.collectionId, collectionId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('import.suchImport'));
  return row;
}

/** The orders an import joined, and which of their totals it moved. */
function joinedOrdersOf(summary: unknown): Record<string, TotalsMoved> {
  return (summary as { joinedOrders?: Record<string, TotalsMoved> } | null)?.joinedOrders ?? {};
}

export function listImportBatches(db: Db, collectionId: string): BatchRow[] {
  return db
    .select()
    .from(importBatches)
    .where(eq(importBatches.collectionId, collectionId))
    .orderBy(desc(importBatches.createdAt))
    .limit(100)
    .all();
}

/** Saved mappings, best match first when a header fingerprint is given. */
export function listImportMappings(db: Db, collectionId: string, fingerprint?: string) {
  const all = db
    .select()
    .from(importMappings)
    .where(and(eq(importMappings.collectionId, collectionId), sql`${importMappings.deletedAt} is null`))
    .orderBy(desc(importMappings.createdAt))
    .all();
  return fingerprint
    ? [
        ...all.filter((m) => m.headerFingerprint === fingerprint),
        ...all.filter((m) => m.headerFingerprint !== fingerprint),
      ]
    : all;
}

/** Where a record came from, if an import made it. */
export function importSourceOf(db: Db, targetType: string, targetId: string) {
  return (
    db
      .select({ batchId: importBatchRows.batchId, sheet: importBatchRows.sourceSheet, row: importBatchRows.sourceRow })
      .from(importBatchRows)
      .where(and(eq(importBatchRows.targetType, targetType), eq(importBatchRows.targetId, targetId)))
      .get() ?? null
  );
}

/**
 * Live rows in `table` whose `column` points at `refId` and that don't belong to the import.
 * A row belongs to the import when its own id, its item or its order is one the import made.
 * Tables without a way to tell are counted in full (the entry is then kept, the safe side).
 */
function countOutside(db: Db, table: string, column: string, refId: string, batchIds: string[]): number {
  const cols = new Set(db.all<{ name: string }>(sql`select name from pragma_table_info(${table})`).map((c) => c.name));
  const owner = cols.has('id') ? 'id' : cols.has('item_id') ? 'item_id' : cols.has('order_id') ? 'order_id' : null;
  const notOurs =
    owner && batchIds.length
      ? sql` and ${sql.identifier(owner)} not in (${sql.join(
          batchIds.map((i) => sql`${i}`),
          sql`, `,
        )})`
      : sql``;
  const live = cols.has('deleted_at') ? sql` and deleted_at is null` : sql``;
  const row = db.get<{ n: number }>(
    sql`select count(*) as n from ${sql.identifier(table)} where ${sql.identifier(column)} = ${refId}${notOurs}${live}`,
  );
  return row?.n ?? 0;
}

/**
 * Forgets imports that were undone or failed: their list entry and their row-by-row record.
 * What they created is already in the trash (or was never made). Returns how many went.
 */
export function clearImportHistory(db: Db, ctx: Context): { cleared: number } {
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const gone = t
      .select({ id: importBatches.id, status: importBatches.status, sourceFilename: importBatches.sourceFilename })
      .from(importBatches)
      .where(and(eq(importBatches.collectionId, ctx.collectionId), inArray(importBatches.status, ['undone', 'failed'])))
      .all();
    if (gone.length === 0) return { cleared: 0 };
    const ids = gone.map((b) => b.id);
    t.delete(importBatchRows).where(inArray(importBatchRows.batchId, ids)).run();
    t.delete(importBatches).where(inArray(importBatches.id, ids)).run();
    for (const b of gone) {
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'delete',
        targetType: 'import_batches',
        targetId: b.id,
        changes: { status: [b.status, null], sourceFilename: [b.sourceFilename, null] },
      });
    }
    return { cleared: gone.length };
  });
}

export interface UndoKept {
  type: 'item' | 'order' | 'product' | 'series_entry';
  id: string;
  name: string | null;
  reason: string;
}

interface UndoPlan {
  trashOrders: string[];
  trashItems: string[];
  trashProducts: string[];
  kept: UndoKept[];
}

/** Splits what an import made into what undo trashes and what stays because it was used since. */
function planUndo(
  db: Db,
  rows: (typeof importBatchRows.$inferSelect)[],
  batch: Pick<BatchRow, 'summary' | 'appliedAt'>,
): UndoPlan {
  const summary = batch.summary;
  const of = (type: string) => rows.filter((r) => r.targetType === type).map((r) => r.targetId);
  const liveItems = (ids: string[]) =>
    ids.length
      ? db
          .select({ id: items.id, name: items.name, productId: items.productId, partOf: items.partOfItemId })
          .from(items)
          .where(and(inArray(items.id, ids), isNull(items.deletedAt)))
          .all()
      : [];
  const I = liveItems(of('item'));
  const itemIds = new Set(I.map((i) => i.id));
  const O = new Set(of('order'));
  /** Lines this import added to orders it didn't make (joined an existing order). */
  const L = new Set(of('order_line'));
  const P = of('product');
  const keptItems = new Map<string, string>();
  const keptOrders = new Map<string, string>();

  // Items of this import on orders or sales that aren't the import's own.
  if (itemIds.size) {
    for (const l of db
      .select({
        lineId: orderLines.id,
        itemId: orderLines.itemId,
        orderId: orders.id,
        direction: orders.direction,
        number: orders.orderNumber,
      })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(and(inArray(orderLines.itemId, [...itemIds]), isNull(orders.deletedAt)))
      .all()) {
      if (!l.itemId || O.has(l.orderId) || L.has(l.lineId) || keptItems.has(l.itemId)) continue;
      keptItems.set(
        l.itemId,
        l.direction === 'sale'
          ? T('import.kept.soldSince')
          : l.number
            ? T('import.kept.onOrderNumber', { number: l.number })
            : T('import.kept.onOrder'),
      );
    }
  }
  // Lines this import added to an order it didn't make come off only while untouched: still on
  // that order, the order not in the trash, no payment of your own and no modification or track
  // movement tied to them. Otherwise the item stays with its line (Codex and Antigravity reviews
  // of 1455d33): taking it off would turn a payment for it into one for the whole order, or fail.
  if (L.size) {
    // A deposit the import made counts as its own only on the line it was made with: one moved
    // to another imported item since keeps that item (Codex review of the third commit).
    const lineOfRow = new Map(
      rows.filter((r) => r.targetType === 'order_line').map((r) => [r.sourceRow, r.targetId] as const),
    );
    const madeFor = new Map(
      rows.filter((r) => r.targetType === 'payment').map((r) => [r.targetId, lineOfRow.get(r.sourceRow)] as const),
    );
    const joined = Object.keys(joinedOrdersOf(summary));
    for (const l of db
      .select({
        id: orderLines.id,
        itemId: orderLines.itemId,
        orderId: orderLines.orderId,
        number: orders.orderNumber,
        deletedAt: orders.deletedAt,
      })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(inArray(orderLines.id, [...L]))
      .all()) {
      if (!l.itemId || !itemIds.has(l.itemId) || keptItems.has(l.itemId)) continue;
      const paidSince = db
        .select({ id: payments.id })
        .from(payments)
        .where(eq(payments.orderLineId, l.id))
        .all()
        .some((p) => madeFor.get(p.id) !== l.id);
      const tied =
        db
          .select({ id: modifications.id })
          .from(modifications)
          .where(eq(modifications.sourceOrderLineId, l.id))
          .get() ||
        db.select({ id: trackMovements.id }).from(trackMovements).where(eq(trackMovements.orderLineId, l.id)).get();
      if (paidSince) keptItems.set(l.itemId, T('import.kept.paidSince'));
      else if (l.deletedAt !== null || !joined.includes(l.orderId) || tied) {
        keptItems.set(
          l.itemId,
          l.number ? T('import.kept.onOrderNumber', { number: l.number }) : T('import.kept.onOrder'),
        );
      }
    }
  }
  // An order this import made keeps everything on it once it has a payment the import didn't
  // make (a deposit or balance paid since): trashing it would hide that payment from your
  // accounts (Codex adversarial review 2026-12-09, batch 4). Older batches didn't record their
  // payments on new orders: for those, only what the import itself would have made counts as its
  // own: a deposit made within a minute of the import, at most one per line (or one per order for
  // the whole-order deposits imports made before 0.5.4) (Codex reviews of 592bffc and 26d41f2).
  // A balance, or a second deposit, keeps the order.
  if (O.size) {
    const ours = new Set(of('payment'));
    const recorded = (summary as { paymentsRecorded?: boolean } | null)?.paymentsRecorded === true;
    const appliedAt = batch.appliedAt ?? 0;
    const legacyLines = new Set<string>();
    const legacyStyle = new Map<string, 'line' | 'order'>();
    for (const p of db
      .select({
        id: payments.id,
        orderId: payments.orderId,
        createdAt: payments.createdAt,
        kind: payments.kind,
        lineId: payments.orderLineId,
      })
      .from(payments)
      .innerJoin(orders, eq(orders.id, payments.orderId))
      // An order already in the trash holds nothing back (Antigravity review of 592bffc).
      .where(and(inArray(payments.orderId, [...O]), isNull(orders.deletedAt)))
      .orderBy(payments.createdAt, payments.id)
      .all()) {
      if (ours.has(p.id) || keptOrders.has(p.orderId)) continue;
      // Before 0.5.4 an import's deposit was one whole-order payment (no line): one per order.
      // An order has one kind or the other, never both (Codex review of ebd5494).
      const slot = p.lineId ?? `order:${p.orderId}`;
      const style = p.lineId ? 'line' : 'order';
      if (
        !recorded &&
        p.kind === 'deposit' &&
        !legacyLines.has(slot) &&
        (legacyStyle.get(p.orderId) ?? style) === style &&
        p.createdAt >= appliedAt &&
        p.createdAt <= appliedAt + 60_000
      ) {
        legacyLines.add(slot);
        legacyStyle.set(p.orderId, style);
        continue;
      }
      keptOrders.set(p.orderId, T('import.kept.orderPaidSince'));
      for (const l of db
        .select({ itemId: orderLines.itemId })
        .from(orderLines)
        .where(eq(orderLines.orderId, p.orderId))
        .all()) {
        if (l.itemId && itemIds.has(l.itemId) && !keptItems.has(l.itemId)) {
          keptItems.set(l.itemId, T('import.kept.orderKept'));
        }
      }
    }
  }
  // Keep things whole: a kept item keeps its set, a kept order keeps its items, and an import
  // order with your own items (or a kept item) on it stays. Repeat until nothing changes.
  const linesOf = (orderId: string) =>
    db
      .select({ itemId: orderLines.itemId })
      .from(orderLines)
      .where(eq(orderLines.orderId, orderId))
      .all()
      .map((l) => l.itemId)
      .filter((x): x is string => !!x);
  for (let changed = true; changed; ) {
    changed = false;
    for (const i of I) {
      if (keptItems.has(i.id) && i.partOf && itemIds.has(i.partOf) && !keptItems.has(i.partOf)) {
        keptItems.set(i.partOf, T('import.kept.setItemKept'));
        changed = true;
      }
      if (!keptItems.has(i.id) && i.partOf && keptItems.has(i.partOf)) {
        keptItems.set(i.id, T('import.kept.setKept'));
        changed = true;
      }
    }
    for (const orderId of O) {
      if (keptOrders.has(orderId)) continue;
      const lineItems = linesOf(orderId);
      const own = lineItems.some((id) => !itemIds.has(id));
      const holdsKept = lineItems.some((id) => keptItems.has(id));
      if (own || holdsKept) {
        keptOrders.set(orderId, own ? T('import.kept.ownItems') : T('import.kept.itemKept'));
        for (const id of lineItems) {
          if (itemIds.has(id) && !keptItems.has(id)) keptItems.set(id, T('import.kept.orderKept'));
        }
        changed = true;
      }
    }
  }

  const trashItems = I.map((i) => i.id).filter((id) => !keptItems.has(id));
  const trashItemSet = new Set(trashItems);
  const trashOrders = [...O].filter((id) => !keptOrders.has(id));
  // Catalog entries that something staying still uses.
  const keptProducts = new Map<string, string>();
  for (const productId of P) {
    const usedByItem = db
      .select({ id: items.id })
      .from(items)
      .where(
        and(
          eq(items.productId, productId),
          isNull(items.deletedAt),
          ...(trashItems.length ? [notInArray(items.id, trashItems)] : []),
        ),
      )
      .get();
    const usedByOrder = db
      .select({ id: orderLines.id })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(
        and(
          eq(orderLines.productId, productId),
          isNull(orders.deletedAt),
          ...(trashOrders.length ? [notInArray(orders.id, trashOrders)] : []),
        ),
      )
      .get();
    const usedInSet = db
      .select({ id: productContents.id })
      .from(productContents)
      .where(and(eq(productContents.childProductId, productId), notInArray(productContents.parentProductId, P)))
      .get();
    const usedBySetTrack = db
      .select({ pack: setTrackLines.packItemId })
      .from(setTrackLines)
      .where(eq(setTrackLines.productId, productId))
      .all()
      .some((r) => !trashItemSet.has(r.pack));
    if (usedByItem) keptProducts.set(productId, T('import.kept.usedByItems'));
    else if (usedByOrder) keptProducts.set(productId, T('import.kept.onKeptOrder'));
    else if (usedInSet || usedBySetTrack) keptProducts.set(productId, T('import.kept.inKeptSet'));
  }

  const names = new Map(I.map((i) => [i.id, i.name]));
  const productNames = new Map(
    (P.length
      ? db.select({ id: products.id, name: products.name }).from(products).where(inArray(products.id, P)).all()
      : []
    ).map((p) => [p.id, p.name]),
  );
  for (const i of I) if (!names.get(i.id) && i.productId) names.set(i.id, productNames.get(i.productId) ?? null);
  const orderNames = new Map(
    (O.size
      ? db
          .select({ id: orders.id, n: orders.orderNumber, on: orders.orderedOn })
          .from(orders)
          .where(inArray(orders.id, [...O]))
          .all()
      : []
    ).map((o) => [o.id, o.n ? T('import.orderNumber', { number: o.n }) : T('import.orderOn', { date: o.on })]),
  );
  return {
    trashOrders,
    trashItems,
    trashProducts: P.filter((id) => !keptProducts.has(id)),
    kept: [
      ...[...keptItems].map(([id, reason]) => ({ type: 'item' as const, id, name: names.get(id) ?? null, reason })),
      ...[...keptOrders].map(([id, reason]) => ({
        type: 'order' as const,
        id,
        name: orderNames.get(id) ?? null,
        reason,
      })),
      ...[...keptProducts].map(([id, reason]) => ({
        type: 'product' as const,
        id,
        name: productNames.get(id) ?? null,
        reason,
      })),
    ],
  };
}

/** The series places undo removes and keeps; a catalog entry undo keeps keeps its places. */
function seriesUndoOf(
  db: Db,
  rows: (typeof importBatchRows.$inferSelect)[],
  batch: Pick<BatchRow, 'appliedAt' | 'summary'>,
  plan: UndoPlan,
): SeriesUndoPlan {
  const placed = (batch.summary as { seriesPlaced?: SeriesPlaced } | null)?.seriesPlaced;
  const keptProducts = new Set(plan.kept.filter((k) => k.type === 'product').map((k) => k.id));
  // A catalog entry still in a series after undo (put in another one by hand since, or kept in
  // its place) stays too: trashing it would leave that place pointing at the trash, and a purge
  // would take the link with it (Codex adversarial review of e3dea9e). A kept catalog entry
  // keeps the places the import gave it as well, so plan again until nothing more stays
  // (Codex review of b11aa46).
  const stillLinked = new Set<string>();
  let series = planSeriesUndo(db, rows, batch.appliedAt ?? 0, keptProducts, placed);
  for (;;) {
    const removing = new Set(series.removeLinks.map(([id]) => id));
    const candidates = plan.trashProducts.filter((id) => !stillLinked.has(id));
    const more = candidates.length
      ? db
          .select({ id: seriesEntryProducts.id, productId: seriesEntryProducts.productId })
          .from(seriesEntryProducts)
          .where(inArray(seriesEntryProducts.productId, candidates))
          .all()
          .filter((l) => !removing.has(l.id))
          .map((l) => l.productId)
      : [];
    if (!more.length) break;
    for (const id of more) {
      stillLinked.add(id);
      keptProducts.add(id);
    }
    series = planSeriesUndo(db, rows, batch.appliedAt ?? 0, keptProducts, placed);
  }
  if (stillLinked.size) {
    const names = new Map(
      db
        .select({ id: products.id, name: products.name })
        .from(products)
        .where(inArray(products.id, [...stillLinked]))
        .all()
        .map((p) => [p.id, p.name]),
    );
    plan.trashProducts = plan.trashProducts.filter((id) => !stillLinked.has(id));
    for (const id of stillLinked) {
      plan.kept.push({ type: 'product', id, name: names.get(id) ?? null, reason: T('import.kept.inSeries') });
    }
  }
  return series;
}

/** What undoing this import would leave in place, and why (shown before you confirm). */
/** The records an import made (a JMRI roster import also lists items it only updated). */
function createdRows(db: Db, batch: BatchRow) {
  return db
    .select()
    .from(importBatchRows)
    .where(and(eq(importBatchRows.batchId, batch.id), eq(importBatchRows.action, 'created')))
    .all();
}

export function previewUndoImport(db: Db, collectionId: string, batchId: string): { kept: UndoKept[] } {
  const batch = getImportBatch(db, collectionId, batchId);
  if ((batch.summary as { mode?: string }).mode === 'update')
    return { kept: previewUndoUpdate(db, collectionId, batch) };
  const rows = createdRows(db, batch);
  const plan = planUndo(db, rows, batch);
  // seriesUndoOf can add to plan.kept, so it runs first.
  const series = seriesUndoOf(db, rows, batch, plan);
  return { kept: [...plan.kept, ...series.kept, ...jmriChangedKept(db, collectionId, batch)] };
}

/** JMRI imports: items whose fields were changed since (Undo leaves those fields alone). */
function jmriChangedKept(db: Db, collectionId: string, batch: BatchRow): UndoKept[] {
  const mode = (batch.summary as { mode?: string }).mode;
  const section = mode === 'jmri_roster' ? 'locomotive' : mode === 'jmri_ops' ? 'equipment' : null;
  if (!section) return [];
  return [...jmriChangedSince(db, collectionId, batch, section)].map(([itemId, n]) =>
    changedSinceKept(db, collectionId, itemId, n),
  );
}

/** Trashes everything an import created. Returns how many records were removed and kept. */
export function undoImport(
  db: Db,
  ctx: Context,
  batchId: string,
): { removed: number; keptReferences: string[]; kept: UndoKept[] } {
  const batch = getImportBatch(db, ctx.collectionId, batchId);
  if (batch.status !== 'applied') throw new CoreError('validation_failed', msg('import.importAppliedSoCannot'));
  // An update puts the old values back instead of trashing anything (update.ts).
  if ((batch.summary as { mode?: string }).mode === 'update')
    return { ...undoUpdate(db, ctx, batch), keptReferences: [] };
  // A JMRI roster or Ops import also updated items it matched: those get their old values back,
  // and only what it created is trashed (roster-import.ts, ops-import.ts).
  const mode = (batch.summary as { mode?: string }).mode;
  const rows = createdRows(db, batch);
  const plan = planUndo(db, rows, batch);
  const seriesPlan = seriesUndoOf(db, rows, batch, plan);
  // Records that stay count as "outside the import" when deciding which list entries can go.
  const keptIds = new Set([...plan.kept, ...seriesPlan.kept].map((k) => k.id));
  const keptItemIds = new Set(plan.kept.filter((k) => k.type === 'item').map((k) => k.id));
  const changedKept = jmriChangedKept(db, ctx.collectionId, batch);
  const ids = rows.map((r) => r.targetId).filter((id) => !keptIds.has(id));
  let removed = 0;
  const keptReferences: string[] = [];

  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const ignoreGone = (fn: () => void) => {
      try {
        fn();
        removed++;
      } catch (e) {
        if (!(e instanceof CoreError && e.code === 'not_found')) throw e;
      }
    };
    // Links on items Undo keeps stay with them (L2 review C4).
    if (mode === 'jmri_roster') restoreJmriRosterImport(t, ctx, batch, keptItemIds);
    if (mode === 'jmri_ops') restoreJmriOpsImport(t, ctx, batch, keptItemIds);
    // Lines (and their deposits) this import added to orders it didn't make come off first.
    const added = rows.filter((r) => r.targetType === 'order_line').map((r) => r.targetId);
    const trashing = new Set(plan.trashItems);
    const lines = added.length
      ? t
          .select({ id: orderLines.id, orderId: orderLines.orderId, itemId: orderLines.itemId })
          .from(orderLines)
          .where(inArray(orderLines.id, added))
          .all()
          .filter((l) => l.itemId && trashing.has(l.itemId))
      : [];
    // A deposit the import made goes with its row's line, even if it was moved to the whole
    // order since (Antigravity review of 1455d33), as long as it's still on that order.
    const lineOfRow = new Map(
      rows.filter((r) => r.targetType === 'order_line').map((r) => [r.sourceRow, r.targetId] as const),
    );
    const removing = new Map(lines.map((l) => [l.id, l.orderId]));
    const paid = rows.filter((r) => r.targetType === 'payment');
    if (paid.length) {
      const where = new Map(
        t
          .select({ id: payments.id, orderId: payments.orderId, lineId: payments.orderLineId })
          .from(payments)
          .where(
            inArray(
              payments.id,
              paid.map((r) => r.targetId),
            ),
          )
          .all()
          .map((p) => [p.id, p] as const),
      );
      for (const r of paid) {
        const lineId = lineOfRow.get(r.sourceRow);
        const p = where.get(r.targetId);
        const orderId = p?.orderId;
        // Moved to another item since: it's that item's now, and stays (Codex review of 9c1fa50).
        const reassigned = p?.lineId != null && p.lineId !== lineId;
        if (lineId && orderId && !reassigned && removing.get(lineId) === orderId) {
          ignoreGone(() => removePayment(t, ctx, orderId, r.targetId));
        }
      }
    }
    const byOrder = new Map<string, string[]>();
    for (const l of lines) byOrder.set(l.orderId, [...(byOrder.get(l.orderId) ?? []), l.id]);
    const joinedOrders = joinedOrdersOf(batch.summary);
    for (const [orderId, lineList] of byOrder) {
      const moved = joinedOrders[orderId] ?? { total: false, subtotal: false };
      ignoreGone(() => removeOrderLines(t, ctx, orderId, lineList, moved));
    }
    // Series places first: links, then the entries left with none.
    removed += undoSeriesRows(t, ctx, seriesPlan);
    for (const id of plan.trashOrders) ignoreGone(() => deleteOrder(t, ctx, id));
    for (const id of plan.trashItems) ignoreGone(() => deleteItem(t, ctx, id));
    for (const id of plan.trashProducts) ignoreGone(() => deleteProduct(t, ctx, id));
    // Barcodes this import added to catalog entries that were already there.
    const codeIds = rows.filter((r) => r.targetType === 'product_identifier').map((r) => r.targetId);
    if (codeIds.length) {
      for (const code of t
        .select({ id: productIdentifiers.id, productId: productIdentifiers.productId })
        .from(productIdentifiers)
        .where(inArray(productIdentifiers.id, codeIds))
        .all()) {
        ignoreGone(() => removeIdentifier(t, ctx, code.productId, code.id));
      }
    }
    // List entries last, and only when nothing outside this import points at them.
    const refRows = rows.filter((r) => isReferenceKind(r.targetType)).reverse();
    for (const r of refRows) {
      const kind = r.targetType as ReferenceKind;
      const usedElsewhere = referencingColumns(kindDef(kind).table).some(
        (ref) => !ref.isMergePointer && countOutside(t, ref.table, ref.column, r.targetId, ids) > 0,
      );
      if (usedElsewhere) keptReferences.push(r.targetId);
      else ignoreGone(() => deleteReference(t, ctx, kind, r.targetId));
    }
    t.update(importBatches)
      .set({ status: 'undone', undoneAt: Date.now(), version: batch.version + 1 })
      .where(eq(importBatches.id, batchId))
      .run();
  });
  return { removed, keptReferences, kept: [...plan.kept, ...seriesPlan.kept, ...changedKept] };
}
