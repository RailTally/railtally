// Item owners (decided 2026-11-28; multi-collection batch 3). In a club collection each item
// can belong to a member, who may not have a login at all (JMRI's "Owner"). They're the
// `members` table; the app calls them item owners to keep them apart from People (logins).
//
//  - No owner on an item means the collection itself owns it.
//  - Names are unique among a collection's live owners (ignoring case).
//  - An owner can be linked to a person who signs in (optional).
//  - Removing an owner gives their items back to the collection (owner cleared, audited).

import type { Db } from '@railtally/db';
import { items, members, memberships } from '@railtally/db/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import { type Context, checkVersion, id } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { parseInput, requiredText, text } from '../validation.ts';

export type ItemOwnerRow = typeof members.$inferSelect;

export interface ItemOwnerView extends ItemOwnerRow {
  /** Live items they own. */
  itemCount: number;
}

const OwnerInput = z.strictObject({
  name: requiredText(120),
  /** A person who signs in and is in this collection. */
  userId: id.nullable().optional(),
  contactNote: text(500).nullable().optional(),
});
const OwnerPatch = OwnerInput.partial().extend({ version: z.number().int().positive() });

export function listItemOwners(db: Db, collectionId: string): ItemOwnerView[] {
  const rows = db
    .select()
    .from(members)
    .where(and(eq(members.collectionId, collectionId), isNull(members.deletedAt)))
    .all();
  const counts = new Map(
    db
      .select({ ownerId: items.ownerMemberId, n: sql<number>`count(*)` })
      .from(items)
      .where(and(eq(items.collectionId, collectionId), isNull(items.deletedAt)))
      .groupBy(items.ownerMemberId)
      .all()
      .map((r) => [r.ownerId, r.n]),
  );
  return rows.map((r) => ({ ...r, itemCount: counts.get(r.id) ?? 0 })).sort((a, b) => a.name.localeCompare(b.name));
}

function checkName(db: Db, collectionId: string, name: string, exceptId?: string): void {
  const clash = db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.collectionId, collectionId),
        isNull(members.deletedAt),
        sql`lower(${members.name}) = lower(${name})`,
      ),
    )
    .all()
    .find((r) => r.id !== exceptId);
  if (clash) throw new CoreError('name_taken', msg('items.ownerTaken', { name }), { fields: { name: ['taken'] } });
}

function checkUser(db: Db, collectionId: string, userId: string | null | undefined): void {
  if (!userId) return;
  const inCollection = db
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.collectionId, collectionId), eq(memberships.userId, userId)))
    .get();
  if (!inCollection) {
    throw new CoreError('validation_failed', msg('items.personIsnTCollection'), {
      fields: { userId: ['not a member'] },
    });
  }
}

function getOwner(db: Db, collectionId: string, ownerId: string): ItemOwnerRow {
  const row = db
    .select()
    .from(members)
    .where(and(eq(members.id, ownerId), eq(members.collectionId, collectionId), isNull(members.deletedAt)))
    .get();
  if (!row) throw new CoreError('not_found', msg('items.suchItemOwner'), { ownerId });
  return row;
}

export function createItemOwner(db: Db, ctx: Context, input: unknown): ItemOwnerRow {
  const data = parseInput(OwnerInput, input);
  checkName(db, ctx.collectionId, data.name);
  checkUser(db, ctx.collectionId, data.userId);
  return db.transaction((tx) => {
    const row = tx
      .insert(members)
      .values({
        collectionId: ctx.collectionId,
        name: data.name,
        userId: data.userId ?? null,
        contactNote: data.contactNote ?? null,
        createdBy: ctx.actor.userId ?? null,
      })
      .returning()
      .get();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'create',
      targetType: 'members',
      targetId: row.id,
      changes: { name: [null, row.name] },
    });
    return row;
  });
}

export function updateItemOwner(db: Db, ctx: Context, ownerId: string, input: unknown): ItemOwnerRow {
  const { version, ...patch } = parseInput(OwnerPatch, input);
  const before = getOwner(db, ctx.collectionId, ownerId);
  checkVersion(before.version, version);
  if (patch.name !== undefined) checkName(db, ctx.collectionId, patch.name, ownerId);
  if (patch.userId !== undefined) checkUser(db, ctx.collectionId, patch.userId);
  return db.transaction((tx) => {
    const after = tx
      .update(members)
      .set({ ...patch, version: before.version + 1, updatedAt: Date.now() })
      .where(eq(members.id, ownerId))
      .returning()
      .get();
    const changes: Record<string, [unknown, unknown]> = {};
    for (const k of Object.keys(patch) as (keyof typeof patch)[]) {
      if (before[k] !== after[k]) changes[k] = [before[k], after[k]];
    }
    if (Object.keys(changes).length) {
      writeAudit(tx as unknown as Db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'members',
        targetId: ownerId,
        changes,
      });
    }
    return after;
  });
}

/** Removes an owner; their items go back to the collection. Returns how many items changed. */
export function deleteItemOwner(db: Db, ctx: Context, ownerId: string): { itemsReturned: number } {
  const before = getOwner(db, ctx.collectionId, ownerId);
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const owned = t
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.collectionId, ctx.collectionId), eq(items.ownerMemberId, ownerId)))
      .all();
    for (const it of owned) {
      t.update(items)
        .set({ ownerMemberId: null, version: sql`${items.version} + 1`, updatedAt: Date.now() })
        .where(eq(items.id, it.id))
        .run();
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'items',
        targetId: it.id,
        changes: { ownerMemberId: [ownerId, null] },
      });
    }
    t.update(members)
      .set({ deletedAt: Date.now(), version: before.version + 1 })
      .where(eq(members.id, ownerId))
      .run();
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'delete',
      targetType: 'members',
      targetId: ownerId,
      changes: { name: [before.name, null] },
    });
    return { itemsReturned: owned.length };
  });
}
