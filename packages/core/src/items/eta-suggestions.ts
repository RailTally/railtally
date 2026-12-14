// Suggested expected dates for preorders (decided 2026-11-27). Claude checks a maker's or
// shop's schedule (it reads the page itself; RailTally never scrapes) and suggests a new
// expected date through MCP. The user accepts or dismisses it in RailTally:
//
//  - Accept changes the item's expected date through updateItem, so the change is recorded
//    in its history like any edit and a later date counts as a push-back.
//  - One open suggestion per item: a newer one replaces the older, which is kept and marked
//    `replaced` in its history, never quietly dismissed (Codex adversarial review 2026-12-09,
//    batch 7; the maintainer chose replace-with-history over refusing the newer one).
//  - Only preordered items take suggestions.

import type { Db } from '@railtally/db';
import { etaSuggestions } from '@railtally/db/schema';
import type { DatePrecision } from '@railtally/shared';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { parseInput, text } from '../validation.ts';
import { etaLabel, parseRoughDate } from './eta.ts';
import { getItem, type ItemView, updateItem } from './service.ts';

export type EtaSuggestionRow = typeof etaSuggestions.$inferSelect;

export interface OpenEtaSuggestion {
  id: string;
  etaOn: string;
  etaPrecision: DatePrecision;
  label: string;
  sourceUrl: string | null;
  note: string | null;
  createdAt: number;
}

const SuggestInput = z.strictObject({
  /** "Q3 2027", "September 2027", "2027-09", "2027", "2027-09-15". */
  expected: z.string().min(4).max(40),
  sourceUrl: z.string().url().max(500).nullable().optional(),
  note: text(500).nullable().optional(),
});

export function suggestEta(
  db: Db,
  ctx: Context,
  itemId: string,
  input: unknown,
): { suggestion: OpenEtaSuggestion | null; unchanged: boolean; replaced: number } {
  const data = parseInput(SuggestInput, input);
  const date = parseRoughDate(data.expected);
  if (!date) {
    throw new CoreError('validation_failed', msg('items.badExpectedDate', { text: data.expected }), {
      fields: { expected: ['not a date'] },
    });
  }
  const item = getItem(db, ctx.collectionId, itemId);
  if (item.deletedAt !== null || item.status !== 'preordered') {
    throw new CoreError('validation_failed', msg('items.preorderedItemsTakeSuggested'), { itemId });
  }
  if (item.etaOn === date.on && item.etaPrecision === date.precision)
    return { suggestion: null, unchanged: true, replaced: 0 };
  const now = Date.now();
  const row = db.transaction((tx) => {
    const replaced = tx
      .update(etaSuggestions)
      .set({ resolvedAt: now, resolution: 'replaced' })
      .where(and(eq(etaSuggestions.itemId, itemId), isNull(etaSuggestions.resolvedAt)))
      .returning({ id: etaSuggestions.id })
      .all();
    for (const old of replaced) {
      writeAudit(tx as unknown as Db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'eta_suggestions',
        targetId: old.id,
        changes: { item: [itemId, itemId], resolution: [null, 'replaced'] },
      });
    }
    const inserted = tx
      .insert(etaSuggestions)
      .values({
        collectionId: ctx.collectionId,
        itemId,
        etaOn: date.on,
        etaPrecision: date.precision,
        sourceUrl: data.sourceUrl ?? null,
        note: data.note ?? null,
        createdBy: ctx.actor.userId ?? null,
      })
      .returning()
      .get();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'create',
      targetType: 'eta_suggestions',
      targetId: inserted.id,
      changes: { item: [null, itemId], eta: [item.etaOn, date.on], precision: [item.etaPrecision, date.precision] },
    });
    return { inserted, replaced: replaced.length };
  });
  return { suggestion: toOpen(row.inserted), unchanged: false, replaced: row.replaced };
}

function toOpen(r: EtaSuggestionRow): OpenEtaSuggestion {
  return {
    id: r.id,
    etaOn: r.etaOn,
    etaPrecision: r.etaPrecision,
    label: etaLabel(r.etaOn, r.etaPrecision),
    sourceUrl: r.sourceUrl,
    note: r.note,
    createdAt: r.createdAt,
  };
}

/** The open suggestion for each of these items. */
export function openEtaSuggestions(db: Db, collectionId: string, itemIds: string[]): Map<string, OpenEtaSuggestion> {
  const out = new Map<string, OpenEtaSuggestion>();
  for (let i = 0; i < itemIds.length; i += 500) {
    for (const r of db
      .select()
      .from(etaSuggestions)
      .where(
        and(
          eq(etaSuggestions.collectionId, collectionId),
          inArray(etaSuggestions.itemId, itemIds.slice(i, i + 500)),
          isNull(etaSuggestions.resolvedAt),
        ),
      )
      .orderBy(desc(etaSuggestions.createdAt))
      .all()) {
      if (!out.has(r.itemId)) out.set(r.itemId, toOpen(r));
    }
  }
  return out;
}

function openRow(db: Db, collectionId: string, suggestionId: string): EtaSuggestionRow {
  const row = db
    .select()
    .from(etaSuggestions)
    .where(and(eq(etaSuggestions.id, suggestionId), eq(etaSuggestions.collectionId, collectionId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('items.suchSuggestion'), { suggestionId });
  if (row.resolvedAt !== null) throw new CoreError('validation_failed', msg('items.suggestionWasAlreadyHandled'));
  return row;
}

function resolve(db: Db, ctx: Context, row: EtaSuggestionRow, resolution: 'accepted' | 'dismissed'): void {
  db.update(etaSuggestions).set({ resolvedAt: Date.now(), resolution }).where(eq(etaSuggestions.id, row.id)).run();
  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'update',
    targetType: 'eta_suggestions',
    targetId: row.id,
    changes: { resolution: [null, resolution] },
  });
}

/** Takes the suggested date: the item's expected date changes (a later one is a push-back). */
export function acceptEtaSuggestion(db: Db, ctx: Context, suggestionId: string): ItemView {
  const row = openRow(db, ctx.collectionId, suggestionId);
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const item = getItem(t, ctx.collectionId, row.itemId);
    const updated = updateItem(t, ctx, row.itemId, {
      version: item.version,
      eta: { on: row.etaOn, precision: row.etaPrecision },
    });
    resolve(t, ctx, row, 'accepted');
    return updated;
  });
}

export function dismissEtaSuggestion(db: Db, ctx: Context, suggestionId: string): void {
  const row = openRow(db, ctx.collectionId, suggestionId);
  db.transaction((tx) => resolve(tx as unknown as Db, ctx, row, 'dismissed'));
}
