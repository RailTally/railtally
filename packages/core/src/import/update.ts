import { type ApplyRequest, replayedImport } from './request.ts';
// "Update existing items" from a spreadsheet (decided 2026-11-27). The usual round trip:
// export items from RailTally (it has a RailTally ID column), fill in or fix columns in Excel
// (weights, say), import with mode "update".
//
//  - Rows are matched by RailTally ID only, so two identical cars can never be mixed up:
//    every row is one specific item. Unknown, trashed or repeated IDs are reported, not
//    guessed.
//  - Blank cells change nothing. Only item-level details are written: weight, length,
//    couplers, wheels, axle length, car type, capacity, DCC, location, serial number, date
//    bought and notes. Cost is read-only: the export's Cost is the total (shipping, mods),
//    so re-importing it would look like a price change; prices are edited on the item.
//  - Columns that describe the product or the lettering (maker, catalog number, scale,
//    name, road name and number, category, status...) are read-only here: road names and
//    numbers change only through a modification, and products are shared by items.
//  - Names must match an existing list entry (an update never adds list entries).
//  - Apply writes each change through the normal services (validation, audit, search) and
//    keeps what each item had before in the batch, so Undo puts the old values back.

import type { Db } from '@railtally/db';
import { collections, importBatches, importBatchRows, importMappings } from '@railtally/db/schema';
import { eq } from 'drizzle-orm';
import { parseNumberText } from '../amount.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { DETAILS_FOR_CATEGORY } from '../items/schemas.ts';
import { getItem, type ItemView, updateItem } from '../items/service.ts';
import { msg, messageText as T } from '../messages.ts';
import { setItemPrice } from '../orders/service.ts';
import { getProduct } from '../products/service.ts';
import type { ReferenceKind } from '../reference/registry.ts';
import { getReference, resolveReference } from '../reference/service.ts';
import { reindexItems } from '../search.ts';
import { parseInput } from '../validation.ts';
import {
  type CellValue,
  headerFingerprint,
  IMPORT_FIELDS,
  type ImportField,
  ImportMapping,
  type ImportMappingConfig,
  ownValues,
} from './mapping.ts';
import {
  asText,
  axleNames,
  colIndex,
  colLetters,
  excelDate,
  guessDcc,
  importDateOrder,
  metresToFeet,
  ouncesToGrams,
  textDate,
} from './plan.ts';
import { changedSinceKept, currentSection, snapshot, stillAsImported } from './undo-guard.ts';

/** Fields an update may write, and where each one lives on the item. */
const UPDATABLE: Partial<Record<ImportField, { detail?: 'equipment' | 'locomotive'; key: string }>> = {
  weightG: { detail: 'equipment', key: 'weightG' },
  weightOz: { detail: 'equipment', key: 'weightG' },
  lengthScaleFt: { detail: 'equipment', key: 'lengthScaleFt' },
  lengthScaleM: { detail: 'equipment', key: 'lengthScaleFt' },
  couplerType: { detail: 'equipment', key: 'couplerTypeId' },
  wheelType: { detail: 'equipment', key: 'wheelTypeId' },
  wheelDiameter: { detail: 'equipment', key: 'wheelDiameterIn' },
  axleLength: { detail: 'equipment', key: 'axleLengthId' },
  carType: { detail: 'equipment', key: 'carTypeId' },
  resistorWheels: { detail: 'equipment', key: 'resistorWheels' },
  capacity: { detail: 'equipment', key: 'capacity' },
  dccStatus: { detail: 'locomotive', key: 'dccStatus' },
  location: { key: 'locationId' },
  serialNumber: { key: 'serialNumber' },
  acquiredOn: { key: 'acquiredOn' },
  notes: { key: 'notes' },
};

const REF_KIND: Partial<Record<ImportField, ReferenceKind>> = {
  couplerType: 'coupler_type',
  wheelType: 'wheel_type',
  axleLength: 'axle_length',
  carType: 'car_type',
  location: 'location',
};

export interface UpdateChange {
  field: ImportField;
  label: string;
  /** For display: names for list entries, numbers and text as read. */
  before: string | null;
  after: string;
}

export interface UpdateRow {
  row: number;
  itemId: string | null;
  /** The item as a person reads it, to check the right car was matched. */
  label: string | null;
  changes: UpdateChange[];
  /** Why the row can't be applied (no ID, unknown ID, repeated ID). */
  problem: string | null;
  /** Cells left alone (not understood, not for this kind of item, not in your lists). */
  warnings: string[];
}

export interface UpdatePlan {
  mode: 'update';
  sheet: string;
  currency: string;
  headers: { column: string; header: CellValue }[];
  rows: UpdateRow[];
  /** Mapped columns an update doesn't write (product or lettering columns). */
  readOnlyColumns: { column: string; field: ImportField; label: string }[];
  counts: { rows: number; matched: number; changed: number; changes: number; problems: number };
}

interface Patch {
  item: Record<string, unknown>;
  equipment: Record<string, unknown>;
  locomotive: Record<string, unknown>;
  price?: { amountMinor: number; currency: string } | null;
}

interface Planned extends UpdateRow {
  patch: Patch;
  before: Patch;
}

function itemLabel(item: ItemView, productName: string | null): string {
  const name = item.name ?? productName ?? T('common.unnamedItem');
  return [name, [item.currentRoadNumber].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
}

function planRows(
  db: Db,
  collectionId: string,
  sheet: { name: string; rows: CellValue[][] },
  mapping: ImportMappingConfig,
) {
  const dateOrder = importDateOrder(db, collectionId, mapping);
  const currency =
    db.select({ c: collections.baseCurrency }).from(collections).where(eq(collections.id, collectionId)).get()?.c ??
    'USD';
  const first = colIndex(mapping.firstColumn);
  const last = Math.max(first, colIndex(mapping.lastColumn));
  const headerCells = sheet.rows[mapping.headerRow - 1] ?? [];
  const headers = Array.from({ length: last - first + 1 }, (_, i) => ({
    column: colLetters(first + i),
    header: headerCells[first + i] ?? null,
  }));
  const fieldColumn = new Map<ImportField, string>();
  for (const [col, spec] of Object.entries(mapping.columns)) {
    const idx = colIndex(col);
    if (spec.field !== 'ignore' && idx >= first && idx <= last && !fieldColumn.has(spec.field)) {
      fieldColumn.set(spec.field, col);
    }
  }
  // Each column's value map once, with only its own keys (not copied for every row).
  const ownedValues = new Map<ImportField, Record<string, string | null> | undefined>(
    [...fieldColumn].map(([f, col]) => [f, ownValues(mapping.columns[col]?.values)]),
  );
  if (!fieldColumn.has('railtallyId')) {
    throw new CoreError('validation_failed', msg('import.mapRailtallyIdColumn'), {
      fields: { columns: ['no RailTally ID column'] },
    });
  }
  const readOnlyColumns = [...fieldColumn.entries()]
    .filter(([f]) => f !== 'railtallyId' && !UPDATABLE[f])
    .map(([field, column]) => ({ column, field, label: IMPORT_FIELDS[field].label }));

  const refName = (kind: ReferenceKind, id: unknown) => {
    if (typeof id !== 'string') return null;
    try {
      return getReference(db, collectionId, kind, id).name;
    } catch {
      return null;
    }
  };
  const seen = new Map<string, number>();
  const rows: Planned[] = [];
  const lastRow = Math.min(mapping.lastRow ?? sheet.rows.length, sheet.rows.length);
  for (let r = mapping.headerRow; r < lastRow; r++) {
    const cells = sheet.rows[r] ?? [];
    if (cells.slice(first, last + 1).every((c) => c === null || c === undefined || String(c).trim() === '')) continue;
    const cell = (f: ImportField): CellValue => {
      const col = fieldColumn.get(f);
      return col ? (cells[colIndex(col)] ?? null) : null;
    };
    const valuesOf = (f: ImportField) => ownedValues.get(f);
    const out: Planned = {
      row: r + 1,
      itemId: null,
      label: null,
      changes: [],
      problem: null,
      warnings: [],
      patch: { item: {}, equipment: {}, locomotive: {} },
      before: { item: {}, equipment: {}, locomotive: {} },
    };
    rows.push(out);
    const id = asText(cell('railtallyId'));
    if (!id) {
      out.problem = T('import.updateNoId');
      continue;
    }
    if (seen.has(id)) {
      out.problem = T('import.updateIdOnOtherRow', { row: seen.get(id) });
      continue;
    }
    seen.set(id, r + 1);
    let item: ItemView;
    try {
      item = getItem(db, collectionId, id);
    } catch {
      out.problem = T('import.updateNoSuchItem');
      continue;
    }
    if (item.deletedAt !== null) {
      out.problem = T('import.updateItemInTrash');
      continue;
    }
    // Counted track takes no price, date, condition or place (§13 2026-12-11): its counts
    // and purchases are kept on the Track page and its orders.
    if (item.trackingMode === 'lot') {
      out.problem = T('import.updateCountedTrack');
      continue;
    }
    out.itemId = item.id;
    const productName = item.productId ? getProduct(db, collectionId, item.productId).name : null;
    out.label = itemLabel(item, productName);
    // A set or pack holds other items and has no details of its own (updateItem refuses
    // them), so say so in the preview instead of failing the whole apply (L2 review C6).
    const isPack = item.role === 'pack';
    const details = isPack ? [] : DETAILS_FOR_CATEGORY[item.category];
    const equipment = (item.equipment ?? {}) as Record<string, unknown>;
    const locomotive = (item.locomotive ?? {}) as Record<string, unknown>;

    const set = (f: ImportField, value: unknown, shown: string, beforeShown: string | null) => {
      const spec = UPDATABLE[f];
      if (!spec) return;
      if (spec.detail && !details.includes(spec.detail)) {
        out.warnings.push(
          isPack
            ? T('import.update.notForPack', { field: IMPORT_FIELDS[f].label })
            : T('import.update.notForCategory', {
                field: IMPORT_FIELDS[f].label,
                category: item.category.replace('_', ' '),
              }),
        );
        return;
      }
      const current =
        spec.detail === 'equipment'
          ? equipment[spec.key]
          : spec.detail === 'locomotive'
            ? locomotive[spec.key]
            : (item as unknown as Record<string, unknown>)[spec.key];
      if ((current ?? null) === value) return; // already that
      const target = spec.detail ? out.patch[spec.detail] : out.patch.item;
      const back = spec.detail ? out.before[spec.detail] : out.before.item;
      if (spec.key in target) return; // weight in g and oz both given: the first wins
      target[spec.key] = value;
      back[spec.key] = current ?? null;
      out.changes.push({ field: f, label: IMPORT_FIELDS[f].label, before: beforeShown, after: shown });
    };
    const num = (f: ImportField): number | null => {
      const v = cell(f);
      if (v === null || String(v).trim() === '') return null;
      // "12,5" is twelve and a half, not 125 (L2 review C2).
      const n = typeof v === 'number' ? v : (parseNumberText(String(v)) ?? Number.NaN);
      if (!Number.isFinite(n) || n <= 0) {
        out.warnings.push(T('import.update.notNumber', { field: IMPORT_FIELDS[f].label, text: String(v) }));
        return null;
      }
      return n;
    };
    const ref = (f: ImportField): string | null => {
      const raw = asText(cell(f));
      const kind = REF_KIND[f];
      if (!raw || !kind) return null;
      const chosen = valuesOf(f)?.[raw];
      if (chosen && chosen !== 'new') return chosen;
      const names = f === 'axleLength' ? axleNames(cell(f)) : [raw];
      const found = names.map((n) => resolveReference(db, collectionId, kind, n)).find(Boolean);
      if (!found) out.warnings.push(T('import.update.notInLists', { field: IMPORT_FIELDS[f].label, text: raw }));
      return found?.id ?? null;
    };

    // Weight: grams, or ounces converted.
    const grams =
      num('weightG') ??
      (() => {
        const oz = num('weightOz');
        return oz === null ? null : ouncesToGrams(oz);
      })();
    if (grams !== null) {
      const field: ImportField = num('weightG') !== null ? 'weightG' : 'weightOz';
      const was = typeof equipment.weightG === 'number' ? `${equipment.weightG} g` : null;
      set(field, grams, `${grams} g`, was);
    }
    const metres = num('lengthScaleM');
    const length = num('lengthScaleFt') ?? (metres === null ? null : metresToFeet(metres));
    if (length !== null)
      set(
        num('lengthScaleFt') !== null ? 'lengthScaleFt' : 'lengthScaleM',
        length,
        `${length} ft`,
        equipment.lengthScaleFt != null ? `${equipment.lengthScaleFt} ft` : null,
      );
    const wheel = num('wheelDiameter');
    if (wheel !== null) {
      const w = Math.round(wheel);
      set('wheelDiameter', w, `${w}"`, equipment.wheelDiameterIn != null ? `${equipment.wheelDiameterIn}"` : null);
    }
    const capacity = num('capacity');
    if (capacity !== null) {
      set(
        'capacity',
        Math.round(capacity),
        String(Math.round(capacity)),
        equipment.capacity != null ? String(equipment.capacity) : null,
      );
    }
    for (const f of ['couplerType', 'wheelType', 'axleLength', 'carType'] as const) {
      const idOf = ref(f);
      const kind = REF_KIND[f] as ReferenceKind;
      const key = UPDATABLE[f]?.key as string;
      if (idOf) set(f, idOf, refName(kind, idOf) ?? idOf, refName(kind, equipment[key]));
    }
    const location = ref('location');
    if (location)
      set('location', location, refName('location', location) ?? location, refName('location', item.locationId));
    const resistor = asText(cell('resistorWheels'));
    if (resistor) {
      const yes = /^(y|yes|true|1|x)$/i.test(resistor);
      set('resistorWheels', yes, yes ? 'Yes' : 'No', equipment.resistorWheels ? 'Yes' : 'No');
    }
    const dcc = asText(cell('dccStatus'));
    if (dcc) {
      const chosen = valuesOf('dccStatus');
      // Chosen as "Leave empty": the cell changes nothing (Antigravity review 2026-12-10).
      const v = chosen && dcc in chosen ? chosen[dcc] : guessDcc(dcc);
      if (chosen && dcc in chosen && v === null) {
        // nothing to change
      } else if (v) set('dccStatus', v, dcc, (locomotive.dccStatus as string | null) ?? null);
      else out.warnings.push(T('import.update.dccNotUnderstood', { text: dcc }));
    }
    const serial = asText(cell('serialNumber'));
    if (serial) set('serialNumber', serial, serial, item.serialNumber);
    const notes = asText(cell('notes'));
    if (notes)
      set(
        'notes',
        notes,
        notes.length > 60 ? `${notes.slice(0, 57)}…` : notes,
        item.notes ? (item.notes.length > 60 ? `${item.notes.slice(0, 57)}…` : item.notes) : null,
      );
    const bought = cell('acquiredOn');
    if (bought !== null && String(bought).trim() !== '') {
      const iso =
        typeof bought === 'number'
          ? excelDate(bought)
          : /^\d{4}-\d{2}-\d{2}/.test(String(bought))
            ? String(bought).slice(0, 10)
            : textDate(String(bought), dateOrder);
      if (!iso) out.warnings.push(T('import.update.dateNotUnderstood', { text: String(bought) }));
      else if (iso !== item.acquiredOn) {
        out.patch.item.acquired = { on: iso, precision: 'day' };
        out.before.item.acquired = item.acquiredOn
          ? { on: item.acquiredOn, precision: item.acquiredPrecision ?? 'day' }
          : null;
        out.changes.push({
          field: 'acquiredOn',
          label: IMPORT_FIELDS.acquiredOn.label,
          before: item.acquiredOn,
          after: iso,
        });
      }
    }
  }
  return { currency, headers, rows, readOnlyColumns };
}

export function planUpdate(
  db: Db,
  collectionId: string,
  sheet: { name: string; rows: CellValue[][] },
  mappingInput: unknown,
): UpdatePlan {
  const mapping = parseInput(ImportMapping, mappingInput);
  const { currency, headers, rows, readOnlyColumns } = planRows(db, collectionId, sheet, mapping);
  return {
    mode: 'update',
    sheet: sheet.name,
    currency,
    headers,
    rows: rows.map(({ patch: _p, before: _b, ...row }) => row),
    readOnlyColumns,
    counts: {
      rows: rows.length,
      matched: rows.filter((r) => r.itemId).length,
      changed: rows.filter((r) => r.changes.length > 0).length,
      changes: rows.reduce((a, r) => a + r.changes.length, 0),
      problems: rows.filter((r) => r.problem).length,
    },
  };
}

function writePatch(db: Db, ctx: Context, itemId: string, p: Patch): void {
  const fields: Record<string, unknown> = { ...p.item };
  if (Object.keys(p.equipment).length) fields.equipment = p.equipment;
  if (Object.keys(p.locomotive).length) fields.locomotive = p.locomotive;
  if (Object.keys(fields).length) {
    const item = getItem(db, ctx.collectionId, itemId);
    updateItem(db, ctx, itemId, { version: item.version, ...fields });
  }
  if (p.price !== undefined) setItemPrice(db, ctx, itemId, p.price);
}

export function applyUpdate(
  db: Db,
  ctx: Context,
  input: {
    sheet: { name: string; rows: CellValue[][] };
    mapping: unknown;
    sourceKind: 'xlsx' | 'csv';
    sourceFilename?: string | null;
    sourceAttachmentId?: string | null;
    request?: ApplyRequest;
  },
): { batch: typeof importBatches.$inferSelect; plan: UpdatePlan } {
  const mapping = parseInput(ImportMapping, input.mapping);
  // Sent again after its reply was lost: the first update is the answer (see applyImport).
  const again = replayedImport(db, ctx.collectionId, input.request);
  if (again) return { batch: again, plan: planUpdate(db, ctx.collectionId, input.sheet, input.mapping) };
  const plan = planUpdate(db, ctx.collectionId, input.sheet, input.mapping);
  const { rows } = planRows(db, ctx.collectionId, input.sheet, mapping);
  const changed = rows.filter((r) => r.itemId && r.changes.length > 0);
  if (changed.length === 0) throw new CoreError('validation_failed', msg('import.nothingUpdateRowChanges'));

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
          config: mapping as unknown as Record<string, unknown>,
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
          mode: 'update',
          sheet: plan.sheet,
          ...plan.counts,
          // What each item had before, for Undo.
          before: changed.map((r) => ({ itemId: r.itemId, before: r.before })),
        } as unknown as Record<string, unknown>,
      })
      .returning()
      .get();
    const afters: { itemId: string; before: Patch; after: Patch }[] = [];
    for (const r of changed) {
      writePatch(t, ctx, r.itemId as string, r.patch);
      afters.push({
        itemId: r.itemId as string,
        before: r.before,
        after: patchSnapshot(t, ctx.collectionId, r.itemId as string, r.before),
      });
      t.insert(importBatchRows)
        .values({
          batchId: batch.id,
          targetType: 'item',
          targetId: r.itemId as string,
          action: 'updated',
          sourceSheet: plan.sheet,
          sourceRow: r.row,
        })
        .run();
    }
    // What each item had before and what the import wrote, so Undo restores only what
    // nobody changed since (L2 review C4).
    t.update(importBatches)
      .set({ summary: { ...(batch.summary as Record<string, unknown>), before: afters } as Record<string, unknown> })
      .where(eq(importBatches.id, batch.id))
      .run();
    return batch.id;
  });
  reindexItems(
    db,
    changed.map((r) => r.itemId as string),
  );
  const batch = db
    .select()
    .from(importBatches)
    .where(eq(importBatches.id, batchId))
    .get() as typeof importBatches.$inferSelect;
  return { batch, plan };
}

/** Undo for an update batch: puts back what each item had. Items since trashed are skipped. */
type UpdateBefore = { itemId: string; before: Patch; after?: Patch };
const SECTIONS = ['item', 'equipment', 'locomotive'] as const;

/** What the import wrote, read back, in the shape of its "before" patch. */
function patchSnapshot(db: Db, collectionId: string, itemId: string, before: Patch): Patch {
  const item = getItem(db, collectionId, itemId);
  const out: Patch = { item: {}, equipment: {}, locomotive: {} };
  for (const sec of SECTIONS) out[sec] = snapshot(currentSection(item, sec), Object.keys(before[sec] ?? {}));
  return out;
}

/** The part of b.before still safe to put back, and how many fields were changed since. */
function restorable(item: ItemView, b: UpdateBefore): { patch: Patch; changed: number } {
  const patch: Patch = { item: {}, equipment: {}, locomotive: {} };
  let changed = 0;
  for (const sec of SECTIONS) {
    const r = stillAsImported(b.before[sec] ?? {}, b.after?.[sec], currentSection(item, sec));
    patch[sec] = r.patch;
    changed += r.changed.length;
  }
  if (b.before.price !== undefined) patch.price = b.before.price;
  return { patch, changed };
}

const isEmptyPatch = (p: Patch) =>
  SECTIONS.every((sec) => Object.keys(p[sec] ?? {}).length === 0) && p.price === undefined;

/** Items whose fields were changed since this update import (the undo preview's list). */
export function previewUndoUpdate(db: Db, collectionId: string, batch: typeof importBatches.$inferSelect) {
  const before = (batch.summary as { before?: UpdateBefore[] }).before ?? [];
  const kept = [];
  for (const b of before) {
    try {
      const item = getItem(db, collectionId, b.itemId);
      if (item.deletedAt !== null) continue;
      const { changed } = restorable(item, b);
      if (changed) kept.push(changedSinceKept(db, collectionId, b.itemId, changed));
    } catch (e) {
      if (!(e instanceof CoreError && e.code === 'not_found')) throw e;
    }
  }
  return kept;
}

export function undoUpdate(
  db: Db,
  ctx: Context,
  batch: typeof importBatches.$inferSelect,
): { removed: number; kept: ReturnType<typeof previewUndoUpdate> } {
  const before = ((batch.summary as { before?: UpdateBefore[] }).before ?? []).slice().reverse();
  const kept = previewUndoUpdate(db, ctx.collectionId, batch);
  let restored = 0;
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    for (const b of before) {
      try {
        const item = getItem(t, ctx.collectionId, b.itemId);
        if (item.deletedAt !== null) continue;
        const { patch } = restorable(item, b);
        if (isEmptyPatch(patch)) continue;
        writePatch(t, ctx, b.itemId, patch);
        restored++;
      } catch (e) {
        if (!(e instanceof CoreError && e.code === 'not_found')) throw e;
      }
    }
    t.update(importBatches)
      .set({ status: 'undone', undoneAt: Date.now(), version: batch.version + 1 })
      .where(eq(importBatches.id, batch.id))
      .run();
  });
  reindexItems(
    db,
    before.map((b) => b.itemId),
  );
  return { removed: restored, kept };
}
