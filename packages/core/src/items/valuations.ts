// Valuations (roadmap 2.6): dated values with a source, kept as history (decided
// 2026-11-25). The current value of each kind is the one with the latest as_of_on (ties:
// the most recently entered). Amounts are entered in the base currency on screen, but any
// currency is stored as given.

import type { Db } from '@railtally/db';
import { collections, items, valuations } from '@railtally/db/schema';
import { VALUATION_BASES, VALUATION_KINDS, VALUATION_SOURCES } from '@railtally/shared';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import { type Context, checkVersion } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { currencyCode, isoDate, parseInput, text } from '../validation.ts';

export type ValuationRow = typeof valuations.$inferSelect;
export type ValuationKind = (typeof VALUATION_KINDS)[number];

const amount = z.number().int().min(0).max(1_000_000_000_000);

const FIELDS = {
  kind: z.enum(VALUATION_KINDS),
  amountMinor: amount,
  currency: currencyCode,
  basis: z.enum(VALUATION_BASES),
  asOfOn: isoDate,
  source: z.enum(VALUATION_SOURCES),
  sourceUrl: z
    .string()
    .trim()
    .max(2000)
    .regex(/^https?:\/\//i, 'a link starting with http:// or https://')
    .nullable(),
  note: text(1000).nullable(),
};

export const CreateValuation = z
  .strictObject(FIELDS)
  .partial()
  .required({ kind: true, amountMinor: true, asOfOn: true });
const UpdateValuation = z
  .strictObject({ version: z.number().int().positive(), ...FIELDS })
  .partial()
  .required({ version: true });

function liveItem(db: Db, collectionId: string, itemId: string) {
  const row = db
    .select({ id: items.id, deletedAt: items.deletedAt })
    .from(items)
    .where(and(eq(items.id, itemId), eq(items.collectionId, collectionId)))
    .get();
  if (!row || row.deletedAt !== null) throw new CoreError('not_found', msg('items.suchItemCollection'), { itemId });
}

function getRow(db: Db, collectionId: string, valuationId: string): ValuationRow {
  const row = db
    .select()
    .from(valuations)
    .where(and(eq(valuations.id, valuationId), eq(valuations.collectionId, collectionId)))
    .get();
  if (!row || row.deletedAt !== null) throw new CoreError('not_found', msg('items.suchValueRecord'), { valuationId });
  return row;
}

/** An item's values, newest first. */
export function listValuations(db: Db, collectionId: string, itemId: string): ValuationRow[] {
  return db
    .select()
    .from(valuations)
    .where(and(eq(valuations.collectionId, collectionId), eq(valuations.itemId, itemId), isNull(valuations.deletedAt)))
    .orderBy(desc(valuations.asOfOn), desc(valuations.createdAt), desc(valuations.id))
    .all();
}

/** The current value of each kind, per item. */
export function currentValues(
  db: Db,
  collectionId: string,
  itemIds: string[],
): Map<string, Partial<Record<ValuationKind, ValuationRow>>> {
  const out = new Map<string, Partial<Record<ValuationKind, ValuationRow>>>();
  if (itemIds.length === 0) return out;
  const rows = db
    .select()
    .from(valuations)
    .where(
      and(eq(valuations.collectionId, collectionId), inArray(valuations.itemId, itemIds), isNull(valuations.deletedAt)),
    )
    .orderBy(asc(valuations.asOfOn), asc(valuations.createdAt), asc(valuations.id))
    .all();
  // Ascending order, so the last one written per kind wins.
  for (const r of rows) {
    const byKind = out.get(r.itemId) ?? {};
    byKind[r.kind] = r;
    out.set(r.itemId, byKind);
  }
  return out;
}

export function addValuation(db: Db, ctx: Context, itemId: string, input: unknown): ValuationRow {
  const data = parseInput(CreateValuation, input);
  liveItem(db, ctx.collectionId, itemId);
  const base = db
    .select({ base: collections.baseCurrency })
    .from(collections)
    .where(eq(collections.id, ctx.collectionId))
    .get()?.base;
  return db.transaction((tx) => {
    const row = tx
      .insert(valuations)
      .values({
        ...data,
        currency: data.currency ?? base ?? 'USD',
        itemId,
        collectionId: ctx.collectionId,
        createdBy: ctx.actor.userId ?? null,
      })
      .returning()
      .get();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'create',
      targetType: 'valuations',
      targetId: row.id,
      changes: { itemId: [null, itemId], kind: [null, row.kind], amountMinor: [null, row.amountMinor] },
    });
    return row;
  });
}

export function updateValuation(db: Db, ctx: Context, valuationId: string, input: unknown): ValuationRow {
  const { version, ...patch } = parseInput(UpdateValuation, input);
  const before = getRow(db, ctx.collectionId, valuationId);
  checkVersion(before.version, version);
  return db.transaction((tx) => {
    const after = tx
      .update(valuations)
      .set({ ...patch, version: before.version + 1, updatedAt: Date.now() })
      .where(eq(valuations.id, valuationId))
      .returning()
      .get();
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of Object.keys(patch)) {
      const k = key as keyof ValuationRow;
      if (before[k] !== after[k]) changes[key] = [before[k], after[k]];
    }
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'valuations',
      targetId: valuationId,
      changes,
    });
    return after;
  });
}

export function deleteValuation(db: Db, ctx: Context, valuationId: string): void {
  const before = getRow(db, ctx.collectionId, valuationId);
  db.transaction((tx) => {
    tx.update(valuations)
      .set({ deletedAt: Date.now(), version: before.version + 1 })
      .where(eq(valuations.id, valuationId))
      .run();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'delete',
      targetType: 'valuations',
      targetId: valuationId,
      changes: { kind: [before.kind, null], amountMinor: [before.amountMinor, null] },
    });
  });
}
