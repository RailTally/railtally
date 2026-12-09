// Attachments (roadmap 1.24–1.25): photos, receipts and manuals linked to items, orders,
// modifications or products.
//
//  - Files are content-addressed: one row per (collection, sha256), so the same receipt
//    attached to two orders is stored once. The bytes live on disk (apps/server); core only
//    keeps the metadata and the rules.
//  - A link points at exactly one target. The first photo on a target becomes its primary
//    photo; there is never more than one primary per target.
//  - A link can only be marked shareable when the file's metadata (EXIF/GPS) was removed.

import type { Db } from '@railtally/db';
import { attachmentLinks, attachments, items, modifications, orders, payments, products } from '@railtally/db/schema';
import { ATTACHMENT_TAGS } from '@railtally/shared';
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import { type Context, id } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { parseInput, text } from '../validation.ts';

export type AttachmentRow = typeof attachments.$inferSelect;
export type LinkRow = typeof attachmentLinks.$inferSelect;

export const LINK_TARGETS = ['item', 'order', 'modification', 'product'] as const;
export type LinkTarget = (typeof LINK_TARGETS)[number];

const TARGET_COLUMN = {
  item: 'itemId',
  order: 'orderId',
  modification: 'modificationId',
  product: 'productId',
} as const satisfies Record<LinkTarget, keyof LinkRow>;

const TARGET_TABLE = { item: items, order: orders, modification: modifications, product: products } as const;

export interface LinkView extends LinkRow {
  attachment: AttachmentRow;
}

const Meta = z.strictObject({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sizeBytes: z.number().int().positive(),
  mimeType: z.string().min(3).max(100),
  originalFilename: text(255).nullable().optional(),
  widthPx: z.number().int().positive().nullable().optional(),
  heightPx: z.number().int().positive().nullable().optional(),
  hasThumbnail: z.boolean(),
  metadataStripped: z.boolean(),
});

const LinkInput = z.strictObject({
  target: z.enum(LINK_TARGETS),
  targetId: id,
  tag: z.enum(ATTACHMENT_TAGS).optional(),
  caption: text(500).nullable().optional(),
  isPrimary: z.boolean().optional(),
});

const LinkPatch = z
  .strictObject({
    tag: z.enum(ATTACHMENT_TAGS),
    caption: text(500).nullable(),
    isPrimary: z.boolean(),
    isShareable: z.boolean(),
    sortOrder: z.number().int().min(0).max(100_000),
  })
  .partial();

// --- Attachments --------------------------------------------------------------------

/**
 * Records a stored file. Returns the existing row when the same bytes were stored before
 * (restoring it if it had been deleted).
 */
/**
 * Whether any attachment record, in any collection (trash included), uses this stored file.
 * Checked again right before a file is deleted from disk.
 */
export function fileInUse(db: Db, sha256: string): boolean {
  return db.select({ id: attachments.id }).from(attachments).where(eq(attachments.sha256, sha256)).get() !== undefined;
}

export function registerAttachment(db: Db, ctx: Context, input: unknown): AttachmentRow {
  const meta = parseInput(Meta, input);
  const existing = db
    .select()
    .from(attachments)
    .where(and(eq(attachments.collectionId, ctx.collectionId), eq(attachments.sha256, meta.sha256)))
    .get();
  if (existing) {
    if (existing.deletedAt === null) return existing;
    return db
      .update(attachments)
      .set({ deletedAt: null, version: existing.version + 1 })
      .where(eq(attachments.id, existing.id))
      .returning()
      .get();
  }
  return db.transaction((tx) => {
    const row = tx
      .insert(attachments)
      .values({ ...meta, collectionId: ctx.collectionId, createdBy: ctx.actor.userId ?? null })
      .returning()
      .get();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'create',
      targetType: 'attachments',
      targetId: row.id,
      changes: { file: [null, meta.originalFilename ?? meta.sha256.slice(0, 12)] },
    });
    return row;
  });
}

export function getAttachment(db: Db, collectionId: string, attachmentId: string): AttachmentRow {
  const row = db
    .select()
    .from(attachments)
    .where(and(eq(attachments.id, attachmentId), eq(attachments.collectionId, collectionId)))
    .get();
  if (!row || row.deletedAt !== null) throw new CoreError('not_found', msg('files.suchFileCollection'));
  return row;
}

// --- Links --------------------------------------------------------------------------

function checkTarget(db: Db, collectionId: string, target: LinkTarget, targetId: string): void {
  const table = TARGET_TABLE[target];
  const row = db
    .select({ id: table.id, deletedAt: table.deletedAt })
    .from(table)
    .where(and(eq(table.id, targetId), eq(table.collectionId, collectionId)))
    .get();
  if (!row || row.deletedAt !== null) {
    throw new CoreError('validation_failed', msg('files.noSuchTarget', { target }), {
      fields: { targetId: [`unknown ${target}`] },
    });
  }
}

function linksOn(db: Db, target: LinkTarget, targetId: string) {
  return db
    .select()
    .from(attachmentLinks)
    .where(eq(attachmentLinks[TARGET_COLUMN[target]], targetId))
    .orderBy(asc(attachmentLinks.sortOrder), asc(attachmentLinks.createdAt), asc(attachmentLinks.id))
    .all();
}

function targetOf(link: LinkRow): { target: LinkTarget; targetId: string } {
  for (const t of LINK_TARGETS) {
    const v = link[TARGET_COLUMN[t]];
    if (v) return { target: t, targetId: v };
  }
  throw new Error('attachment link without a target');
}

/** Files attached to one item/order/modification/product, primary first, then in order. */
export function listAttachments(db: Db, collectionId: string, target: LinkTarget, targetId: string): LinkView[] {
  checkTarget(db, collectionId, target, targetId);
  const links = linksOn(db, target, targetId);
  if (links.length === 0) return [];
  const files = new Map(
    db
      .select()
      .from(attachments)
      .where(
        inArray(
          attachments.id,
          links.map((l) => l.attachmentId),
        ),
      )
      .all()
      .map((a) => [a.id, a]),
  );
  return links
    .filter((l) => files.get(l.attachmentId)?.deletedAt === null)
    .map((l) => ({ ...l, attachment: files.get(l.attachmentId) as AttachmentRow }))
    .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
}

const isPhoto = (a: AttachmentRow) => a.mimeType.startsWith('image/');

export function linkAttachment(db: Db, ctx: Context, attachmentId: string, input: unknown): LinkView {
  const data = parseInput(LinkInput, input);
  const file = getAttachment(db, ctx.collectionId, attachmentId);
  checkTarget(db, ctx.collectionId, data.target, data.targetId);
  const column = TARGET_COLUMN[data.target];
  const existing = linksOn(db, data.target, data.targetId);
  const already = existing.find((l) => l.attachmentId === attachmentId);
  if (already) return { ...already, attachment: file };

  const tag = data.tag ?? (isPhoto(file) ? 'photo' : 'invoice');
  // The first photo on a target is its primary photo.
  const primary = data.isPrimary ?? (tag === 'photo' && !existing.some((l) => l.isPrimary));
  const row = db.transaction((tx) => {
    if (primary) {
      tx.update(attachmentLinks).set({ isPrimary: false }).where(eq(attachmentLinks[column], data.targetId)).run();
    }
    const inserted = tx
      .insert(attachmentLinks)
      .values({
        collectionId: ctx.collectionId,
        attachmentId,
        [column]: data.targetId,
        tag,
        caption: data.caption ?? null,
        isPrimary: primary,
        sortOrder: existing.length,
      })
      .returning()
      .get();
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: `${data.target}s`,
      targetId: data.targetId,
      changes: { [`attachment.${tag}`]: [null, file.originalFilename ?? file.id] },
    });
    return inserted;
  });
  return { ...row, attachment: file };
}

function getLink(db: Db, collectionId: string, linkId: string): LinkRow {
  const row = db
    .select()
    .from(attachmentLinks)
    .where(and(eq(attachmentLinks.id, linkId), eq(attachmentLinks.collectionId, collectionId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('files.suchAttachmentHere'));
  return row;
}

export function updateAttachmentLink(db: Db, ctx: Context, linkId: string, input: unknown): LinkView {
  const patch = parseInput(LinkPatch, input);
  const before = getLink(db, ctx.collectionId, linkId);
  const file = getAttachment(db, ctx.collectionId, before.attachmentId);
  if (patch.isShareable && !file.metadataStripped) {
    throw new CoreError('validation_failed', msg('files.filesTheirLocationCamera'), {
      fields: { isShareable: ['metadata not removed'] },
    });
  }
  const { target, targetId } = targetOf(before);
  const column = TARGET_COLUMN[target];
  const after = db.transaction((tx) => {
    if (patch.isPrimary) {
      tx.update(attachmentLinks)
        .set({ isPrimary: false })
        .where(and(eq(attachmentLinks[column], targetId), ne(attachmentLinks.id, linkId)))
        .run();
    }
    const updated = tx.update(attachmentLinks).set(patch).where(eq(attachmentLinks.id, linkId)).returning().get();
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of Object.keys(patch)) {
      const k = key as keyof LinkRow;
      if (before[k] !== updated[k]) changes[`attachment.${key}`] = [before[k], updated[k]];
    }
    if (Object.keys(changes).length > 0) {
      writeAudit(tx as unknown as Db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: `${target}s`,
        targetId,
        changes,
      });
    }
    return updated;
  });
  return { ...after, attachment: file };
}

/**
 * Removes a file from one target. If that was the primary photo, the next photo takes over.
 * A file no longer attached anywhere goes to the trash (its bytes stay on disk).
 */
export function unlinkAttachment(db: Db, ctx: Context, linkId: string): void {
  const link = getLink(db, ctx.collectionId, linkId);
  const { target, targetId } = targetOf(link);
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    t.update(payments).set({ receiptLinkId: null }).where(eq(payments.receiptLinkId, linkId)).run();
    t.delete(attachmentLinks).where(eq(attachmentLinks.id, linkId)).run();
    if (link.isPrimary) {
      const nextPhoto = linksOn(t, target, targetId).find((l) => l.tag === 'photo');
      if (nextPhoto)
        t.update(attachmentLinks).set({ isPrimary: true }).where(eq(attachmentLinks.id, nextPhoto.id)).run();
    }
    const stillUsed = t
      .select({ id: attachmentLinks.id })
      .from(attachmentLinks)
      .where(eq(attachmentLinks.attachmentId, link.attachmentId))
      .get();
    if (!stillUsed) {
      t.update(attachments).set({ deletedAt: Date.now() }).where(eq(attachments.id, link.attachmentId)).run();
    }
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: `${target}s`,
      targetId,
      changes: { [`attachment.${link.tag}`]: [link.attachmentId, null] },
    });
  });
}

/** Primary photo per item (for list thumbnails). */
export function primaryPhotos(db: Db, collectionId: string, itemIds: string[]): Map<string, string> {
  if (itemIds.length === 0) return new Map();
  const rows = db
    .select({ itemId: attachmentLinks.itemId, attachmentId: attachmentLinks.attachmentId })
    .from(attachmentLinks)
    .innerJoin(attachments, eq(attachments.id, attachmentLinks.attachmentId))
    .where(
      and(
        eq(attachmentLinks.collectionId, collectionId),
        eq(attachmentLinks.isPrimary, true),
        inArray(attachmentLinks.itemId, itemIds),
        isNull(attachments.deletedAt),
      ),
    )
    .all();
  return new Map(rows.map((r) => [r.itemId as string, r.attachmentId]));
}
