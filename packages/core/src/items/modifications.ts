// Modifications (roadmap 1.7): renumbering, repainting, weathering, coupler swaps, DCC
// installs… Each one records what changed and applies it to the item in the same
// transaction. This is the only way the current road name/number/paint change once an
// item is owned (docs/data-model.md §10.3).
//
//  - `changes` input is shaped like an item edit: `{ currentRoadNumber, equipment: {…} }`.
//    It is stored as [{ field, before, after }] with snake_case field names
//    (`current_road_number`, `equipment.coupler_type_id`).
//  - The same job across many items shares a group_id. Its cost is either charged to
//    each item (`costSplit: 'each'`) or split across them exactly (`'total'`).
//  - Removing a modification undoes its changes, but only if nothing has changed those
//    fields since; otherwise record a new modification instead.

import type { Db } from '@railtally/db';
import {
  itemElectronics,
  itemEquipment,
  itemLocomotive,
  itemStructure,
  items,
  members,
  modifications,
  newId,
} from '@railtally/db/schema';
import { MODIFICATION_KINDS, PERFORMERS } from '@railtally/shared';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import { type Context, checkReferenceLinks, checkVersion, id, money, splitByWeights } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { normalizeRoadNumber } from '../normalize.ts';
import { toSnake } from '../reference/foreign-keys.ts';
import type { ReferenceKind } from '../reference/registry.ts';
import { getReference } from '../reference/service.ts';
import { reindexItems } from '../search.ts';
import { fuzzyDate, parseInput, reportingMark, text } from '../validation.ts';
import {
  DETAIL_LINKS,
  DETAILS_FOR_CATEGORY,
  ElectronicsInput,
  EquipmentInput,
  LocomotiveInput,
  StructureInput,
} from './schemas.ts';
import { getItem, type ItemView } from './service.ts';

export type ModificationRow = typeof modifications.$inferSelect;
type Change = { field: string; before: unknown; after: unknown };

const ItemChanges = z
  .strictObject({
    currentRoadNameId: id.nullable(),
    currentRoadNumber: text(40).nullable(),
    currentReportingMark: reportingMark.nullable(),
    currentPaintSchemeId: id.nullable(),
    isWeathered: z.boolean(),
    conditionGrade: z.number().int().min(1).max(10).nullable(),
    equipment: EquipmentInput,
    locomotive: LocomotiveInput,
    structure: StructureInput,
    electronics: ElectronicsInput,
  })
  .partial();

const ITEM_CHANGE_LINKS: Record<string, ReferenceKind> = {
  currentRoadNameId: 'road_name',
  currentPaintSchemeId: 'paint_scheme',
};

const DETAILS = ['equipment', 'locomotive', 'structure', 'electronics'] as const;
type DetailKey = (typeof DETAILS)[number];

export const ModificationFields = {
  kind: z.enum(MODIFICATION_KINDS),
  performed: fuzzyDate.nullable(),
  performedBy: z.enum(PERFORMERS),
  performedByMemberId: id.nullable(),
  performedByName: text(200).nullable(),
  description: text(4000).nullable(),
  cost: money.nullable(),
};

const CreateModification = z
  .strictObject({
    ...ModificationFields,
    changes: ItemChanges,
    /** Group jobs: charge `cost` to each item, or split it across them. Default 'each'. */
    costSplit: z.enum(['each', 'total']),
  })
  .partial()
  .required({ kind: true });

const UpdateModification = z
  .strictObject({ version: z.number().int().positive(), ...ModificationFields })
  .omit({ kind: true })
  .partial()
  .required({ version: true });

// --- Helpers ------------------------------------------------------------------------

function modificationColumns(input: Record<string, unknown>): Partial<typeof modifications.$inferInsert> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (key === 'performed') {
      const v = value as { on: string; precision: string } | null;
      out.performedOn = v?.on ?? null;
      out.performedPrecision = v?.precision ?? null;
    } else if (key === 'cost') {
      const v = value as { amountMinor: number; currency: string } | null;
      out.costMinor = v?.amountMinor ?? null;
      out.costCurrency = v?.currency ?? null;
    } else {
      out[key] = value;
    }
  }
  return out as Partial<typeof modifications.$inferInsert>;
}

function checkPerformer(db: Db, ctx: Context, data: { performedBy?: string; performedByMemberId?: string | null }) {
  if (data.performedByMemberId) {
    const m = db
      .select({ id: members.id })
      .from(members)
      .where(and(eq(members.id, data.performedByMemberId), eq(members.collectionId, ctx.collectionId)))
      .get();
    if (!m) {
      throw new CoreError('validation_failed', msg('items.performedbymemberidMemberCollection'), {
        fields: { performedByMemberId: ['unknown member'] },
      });
    }
  }
}

/** Works out the [{field, before, after}] list for one item, leaving out no-op changes. */
function planChanges(item: ItemView, changes: z.infer<typeof ItemChanges>): Change[] {
  const out: Change[] = [];
  const allowed = DETAILS_FOR_CATEGORY[item.category];
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) continue;
    if ((DETAILS as readonly string[]).includes(key)) {
      const detailKey = key as DetailKey;
      if (!allowed.includes(detailKey)) {
        throw new CoreError(
          'validation_failed',
          msg('items.noDetailsForCategory', { category: item.category.replace('_', ' '), section: key }),
          {
            fields: { [`changes.${key}`]: ['not for this category'] },
            itemId: item.id,
          },
        );
      }
      const current = (item[detailKey] ?? {}) as Record<string, unknown>;
      for (const [field, after] of Object.entries(value as Record<string, unknown>)) {
        const before = current[field] ?? null;
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          out.push({ field: `${key}.${toSnake(field)}`, before, after });
        }
      }
    } else {
      const before = item[key as keyof ItemView] ?? null;
      if (JSON.stringify(before) !== JSON.stringify(value)) out.push({ field: toSnake(key), before, after: value });
    }
  }
  return out;
}

const toCamel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** Writes changes (stored form) onto the item and its detail records. */
function applyChanges(tx: Db, item: ItemView, changes: Change[], direction: 'after' | 'before', now: number): void {
  const itemSet: Record<string, unknown> = {};
  const detailSets: Partial<Record<DetailKey, Record<string, unknown>>> = {};
  for (const c of changes) {
    const value = c[direction];
    const [head, tail] = c.field.split('.');
    if (tail && (DETAILS as readonly string[]).includes(head as string)) {
      const key = head as DetailKey;
      const d = detailSets[key] ?? {};
      d[toCamel(tail)] = value;
      detailSets[key] = d;
    } else {
      const key = toCamel(c.field);
      itemSet[key] = value;
      if (key === 'currentRoadNumber') itemSet.currentRoadNumberNorm = normalizeRoadNumber(value as string | null);
    }
  }
  tx.update(items)
    .set({ ...itemSet, version: item.version + 1, updatedAt: now })
    .where(eq(items.id, item.id))
    .run();
  for (const [key, values] of Object.entries(detailSets)) {
    const table = DETAIL_TABLE[key as DetailKey];
    tx.update(table).set(values).where(eq(table.itemId, item.id)).run();
  }
}

const DETAIL_TABLE = {
  equipment: itemEquipment,
  locomotive: itemLocomotive,
  structure: itemStructure,
  electronics: itemElectronics,
} as const;

// --- Reading ------------------------------------------------------------------------

export function getModification(db: Db, collectionId: string, modificationId: string): ModificationRow {
  const row = db
    .select()
    .from(modifications)
    .where(and(eq(modifications.id, modificationId), eq(modifications.collectionId, collectionId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('items.suchModificationCollection'), { modificationId });
  return row;
}

export function listModifications(db: Db, collectionId: string, itemId: string): ModificationRow[] {
  getItem(db, collectionId, itemId);
  return db
    .select()
    .from(modifications)
    .where(and(eq(modifications.itemId, itemId), isNull(modifications.deletedAt)))
    .orderBy(asc(modifications.createdAt), asc(modifications.id))
    .all();
}

// --- Writing ------------------------------------------------------------------------

/**
 * Records the same modification on one or more items and applies its changes.
 * More than one item → they share a group_id.
 */
export function addModification(db: Db, ctx: Context, itemIds: string[], input: unknown): ModificationRow[] {
  const data = parseInput(CreateModification, input);
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) throw new CoreError('validation_failed', msg('items.pickLeastOneItem'));
  if (ids.length > 1000) throw new CoreError('validation_failed', msg('items.most1000ItemsPer'));
  checkPerformer(db, ctx, data);

  const changes = data.changes ?? {};
  checkReferenceLinks(db, ctx.collectionId, ITEM_CHANGE_LINKS, changes);
  for (const key of DETAILS) {
    if (changes[key]) checkReferenceLinks(db, ctx.collectionId, DETAIL_LINKS[key] ?? {}, changes[key]);
  }

  const targets = ids.map((itemId) => {
    const item = getItem(db, ctx.collectionId, itemId);
    if (item.deletedAt !== null) throw new CoreError('not_found', msg('items.itemTrash'), { itemId });
    if (item.role === 'pack') {
      throw new CoreError('validation_failed', msg('items.modifyItemsPackPack'), { itemId });
    }
    return { item, planned: planChanges(item, changes) };
  });

  const costs =
    data.cost && data.costSplit === 'total'
      ? splitByWeights(
          data.cost.amountMinor,
          ids.map(() => 1),
        )
      : ids.map(() => data.cost?.amountMinor ?? null);
  const groupId = ids.length > 1 ? newId() : null;
  const { changes: _c, costSplit: _s, ...fields } = data;
  const now = Date.now();

  const created = db.transaction((tx) => {
    const t = tx as unknown as Db;
    return targets.map(({ item, planned }, i) => {
      const row = t
        .insert(modifications)
        .values({
          ...modificationColumns(fields),
          kind: data.kind,
          collectionId: ctx.collectionId,
          itemId: item.id,
          changes: planned,
          costMinor: costs[i] ?? null,
          costCurrency: data.cost ? data.cost.currency : null,
          groupId,
          createdBy: ctx.actor.userId ?? null,
        })
        .returning()
        .get();
      if (planned.length > 0) applyChanges(t, item, planned, 'after', now);
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'create',
        targetType: 'modifications',
        targetId: row.id,
        changes: Object.fromEntries(planned.map((c) => [c.field, [c.before, c.after]])),
      });
      return row;
    });
  });
  reindexItems(db, ids);
  return created;
}

/** Edits the record (date, who, cost, description). The changes themselves are fixed. */
export function updateModification(db: Db, ctx: Context, modificationId: string, input: unknown): ModificationRow {
  const { version, ...patch } = parseInput(UpdateModification, input);
  const before = getModification(db, ctx.collectionId, modificationId);
  if (before.deletedAt !== null) throw new CoreError('not_found', msg('items.modificationWasRemoved'));
  checkVersion(before.version, version);
  checkPerformer(db, ctx, patch);
  const columns = modificationColumns(patch);
  return db.transaction((tx) => {
    const updated = tx
      .update(modifications)
      .set({ ...columns, version: before.version + 1 })
      .where(eq(modifications.id, modificationId))
      .returning()
      .get();
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of Object.keys(columns)) {
      const k = key as keyof ModificationRow;
      if (JSON.stringify(before[k]) !== JSON.stringify(updated[k])) changes[key] = [before[k], updated[k]];
    }
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'modifications',
      targetId: modificationId,
      changes,
    });
    return updated;
  });
}

/** Removes a modification and undoes its changes, if nothing has changed those fields since. */
export function removeModification(db: Db, ctx: Context, modificationId: string): void {
  const mod = getModification(db, ctx.collectionId, modificationId);
  if (mod.deletedAt !== null) return;
  const item = getItem(db, ctx.collectionId, mod.itemId);
  const current = (field: string): unknown => {
    const [head, tail] = field.split('.');
    if (tail && (DETAILS as readonly string[]).includes(head as string)) {
      return ((item[head as DetailKey] ?? {}) as Record<string, unknown>)[toCamel(tail)] ?? null;
    }
    return item[toCamel(field) as keyof ItemView] ?? null;
  };
  // A newer live modification that touched one of these fields wins, even when the field now
  // reads what this one wrote (100 → 200 → 300 → 200): putting back this one's "before" would
  // overwrite it (adversarial review 2026-12-09 #5).
  // List entries named in the changes may have been merged since (follow to the survivor) or
  // put in the trash (refuse: putting one back would point the item at it). Pre-beta review 7d.
  const linkKind = (field: string): ReferenceKind | undefined => {
    const [head, tail] = field.split('.');
    if (tail && (DETAILS as readonly string[]).includes(head as string))
      return DETAIL_LINKS[head as string]?.[toCamel(tail)];
    return ITEM_CHANGE_LINKS[toCamel(field)];
  };
  const trashed: string[] = [];
  const live = (field: string, value: unknown, side: 'before' | 'after'): unknown => {
    const kind = linkKind(field);
    if (!kind || typeof value !== 'string') return value;
    // To the end of the merges, trashed or not: an item a merge repointed holds the last entry
    // even when that one went to the trash later (Antigravity review of item 7).
    let ref = getReference(db, ctx.collectionId, kind, value);
    for (let hops = 0; ref.mergedIntoId !== null && hops < 20; hops++) {
      ref = getReference(db, ctx.collectionId, kind, ref.mergedIntoId);
    }
    if (side === 'before' && (ref.deletedAt !== null || ref.mergedIntoId !== null)) trashed.push(field);
    return ref.id;
  };
  const changes = mod.changes.map((c) => ({
    ...c,
    before: live(c.field, c.before, 'before'),
    after: live(c.field, c.after, 'after'),
  }));
  const isNewer = (m: ModificationRow) =>
    m.createdAt > mod.createdAt || (m.createdAt === mod.createdAt && m.id > mod.id);
  const newerFields = new Set(
    listModifications(db, ctx.collectionId, mod.itemId)
      .filter((m) => m.id !== mod.id && isNewer(m))
      .flatMap((m) => m.changes.map((c) => c.field)),
  );
  const drifted = changes.filter(
    (c) => newerFields.has(c.field) || JSON.stringify(current(c.field)) !== JSON.stringify(c.after),
  );
  if (drifted.length > 0) {
    throw new CoreError('validation_failed', msg('items.thoseFieldsHaveChanged'), {
      fields: Object.fromEntries(drifted.map((c) => [c.field, ['changed since']])),
    });
  }
  if (trashed.length > 0) {
    throw new CoreError('validation_failed', msg('items.modificationBeforeInTrash'), {
      fields: Object.fromEntries(trashed.map((f) => [f, ['in the trash']])),
    });
  }
  const now = Date.now();
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    t.update(modifications)
      .set({ deletedAt: now, version: mod.version + 1 })
      .where(eq(modifications.id, modificationId))
      .run();
    if (changes.length > 0) applyChanges(t, item, changes, 'before', now);
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'delete',
      targetType: 'modifications',
      targetId: modificationId,
      changes: Object.fromEntries(mod.changes.map((c) => [c.field, [c.after, c.before]])),
    });
  });
  reindexItems(db, [mod.itemId]);
}
