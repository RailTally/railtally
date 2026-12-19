// Missing files (2026-12-09): attachment rows whose bytes aren't in the attachments folder (a
// disk problem, a file deleted by hand, an older archive that left one out). Finding them needs
// the disk, so apps/server does that and passes the sha256 list here; core keeps the rules for
// describing, forgetting and replacing them, install-wide (instance admin only, in the routes).
//
//  - Forget: the record goes, with every link to it. The next photo on a target becomes its
//    primary, a payment's receipt reference is cleared, and each target's history says so.
//  - Replace: the record points at a new file (cleaned the same way as any upload). If the
//    collection already holds that file, the links move to that record instead.

import type { Db } from '@railtally/db';
import {
  attachmentLinks,
  attachments,
  catalogPhotoSends,
  collections,
  importBatches,
  items,
  modifications,
  orders,
  payments,
  products,
  valuations,
} from '@railtally/db/schema';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { parseInput, text } from '../validation.ts';

export interface MissingFileUse {
  target: 'item' | 'order' | 'modification' | 'product' | 'valuation';
  targetId: string;
  /** The item's name, the order's number, the product's name; null when it has none. */
  label: string | null;
  tag: string;
}

export interface MissingFile {
  attachmentId: string;
  collectionId: string;
  collectionName: string;
  sha256: string;
  originalFilename: string | null;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
  inTrash: boolean;
  uses: MissingFileUse[];
}

/** The attachment rows (every collection) with these sha256, and what each is attached to. */
export function describeMissingFiles(db: Db, shas: string[]): MissingFile[] {
  const out: MissingFile[] = [];
  for (let i = 0; i < shas.length; i += 500) {
    const rows = db
      .select({ a: attachments, collectionName: collections.name })
      .from(attachments)
      .innerJoin(collections, eq(collections.id, attachments.collectionId))
      .where(inArray(attachments.sha256, shas.slice(i, i + 500)))
      .all();
    for (const { a, collectionName } of rows) {
      out.push({
        attachmentId: a.id,
        collectionId: a.collectionId,
        collectionName,
        sha256: a.sha256,
        originalFilename: a.originalFilename,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
        createdAt: a.createdAt,
        inTrash: a.deletedAt !== null,
        uses: usesOf(db, a.id),
      });
    }
  }
  return out.sort((x, y) => x.collectionName.localeCompare(y.collectionName) || x.createdAt - y.createdAt);
}

function usesOf(db: Db, attachmentId: string): MissingFileUse[] {
  const links = db.select().from(attachmentLinks).where(eq(attachmentLinks.attachmentId, attachmentId)).all();
  return links.map((l): MissingFileUse => {
    if (l.itemId) {
      // Most items take their name from their product (found in the release preview, 2026-12-09).
      const r = db
        .select({ name: items.name, productName: products.name })
        .from(items)
        .leftJoin(products, eq(products.id, items.productId))
        .where(eq(items.id, l.itemId))
        .get();
      return { target: 'item', targetId: l.itemId, label: r?.name ?? r?.productName ?? null, tag: l.tag };
    }
    if (l.orderId) {
      const r = db.select({ n: orders.orderNumber }).from(orders).where(eq(orders.id, l.orderId)).get();
      return { target: 'order', targetId: l.orderId, label: r?.n ?? null, tag: l.tag };
    }
    if (l.productId) {
      const r = db.select({ name: products.name }).from(products).where(eq(products.id, l.productId)).get();
      return { target: 'product', targetId: l.productId, label: r?.name ?? null, tag: l.tag };
    }
    if (l.modificationId) {
      const r = db
        .select({ kind: modifications.kind })
        .from(modifications)
        .where(eq(modifications.id, l.modificationId))
        .get();
      return { target: 'modification', targetId: l.modificationId, label: r?.kind ?? null, tag: l.tag };
    }
    return { target: 'valuation', targetId: l.valuationId ?? '', label: null, tag: l.tag };
  });
}

/**
 * Where a link's change is recorded: its target, except a valuation's file, which goes in the
 * history of the valuation's item (a valuation's own entries read as value changes).
 */
function auditTarget(db: Db, l: typeof attachmentLinks.$inferSelect): { type: string; id: string } {
  if (l.itemId) return { type: 'items', id: l.itemId };
  if (l.orderId) return { type: 'orders', id: l.orderId };
  if (l.productId) return { type: 'products', id: l.productId };
  if (l.modificationId) return { type: 'modifications', id: l.modificationId };
  const v = db
    .select({ itemId: valuations.itemId })
    .from(valuations)
    .where(eq(valuations.id, l.valuationId ?? ''))
    .get();
  return { type: 'items', id: v?.itemId ?? l.valuationId ?? '' };
}

const TARGET_KEYS = ['itemId', 'orderId', 'productId', 'modificationId', 'valuationId'] as const;

function rowOf(db: Db, ctx: Context, attachmentId: string) {
  const row = db
    .select()
    .from(attachments)
    .where(and(eq(attachments.id, attachmentId), eq(attachments.collectionId, ctx.collectionId)))
    .get();
  if (!row) throw new CoreError('not_found', msg('files.suchFileCollection'));
  return row;
}

/**
 * Removes the record of a file whose bytes are gone, and every link to it. The caller (the
 * server) checks the file really is missing first; core never sees the disk.
 */
export function forgetMissingFile(db: Db, ctx: Context, attachmentId: string): void {
  const row = rowOf(db, ctx, attachmentId);
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    const links = t.select().from(attachmentLinks).where(eq(attachmentLinks.attachmentId, row.id)).all();
    const linkIds = links.map((l) => l.id);
    if (linkIds.length) {
      t.update(payments).set({ receiptLinkId: null }).where(inArray(payments.receiptLinkId, linkIds)).run();
      t.delete(attachmentLinks).where(inArray(attachmentLinks.id, linkIds)).run();
    }
    t.update(importBatches).set({ sourceAttachmentId: null }).where(eq(importBatches.sourceAttachmentId, row.id)).run();
    // A target that lost its primary photo gets the next one.
    for (const l of links.filter((x) => x.isPrimary)) {
      const key = TARGET_KEYS.find((k) => l[k] !== null);
      if (!key) continue;
      const next = t
        .select({ id: attachmentLinks.id })
        .from(attachmentLinks)
        .where(and(eq(attachmentLinks[key], l[key] as string), eq(attachmentLinks.tag, 'photo')))
        .orderBy(asc(attachmentLinks.sortOrder), asc(attachmentLinks.createdAt), asc(attachmentLinks.id))
        .get();
      if (next) t.update(attachmentLinks).set({ isPrimary: true }).where(eq(attachmentLinks.id, next.id)).run();
    }
    t.delete(catalogPhotoSends).where(eq(catalogPhotoSends.attachmentId, row.id)).run();
    t.delete(attachments).where(eq(attachments.id, row.id)).run();
    const name = row.originalFilename ?? row.sha256.slice(0, 12);
    for (const l of links) {
      const target = auditTarget(t, l);
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: target.type,
        targetId: target.id,
        changes: { [`attachment.${l.tag}`]: [name, null], reason: [null, 'file_missing'] },
      });
    }
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'delete',
      targetType: 'attachments',
      targetId: row.id,
      changes: { file: [name, null], reason: [null, 'file_missing'] },
    });
  });
}

const Replacement = z.strictObject({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  sizeBytes: z.number().int().positive(),
  mimeType: z.string().min(3).max(100),
  originalFilename: text(255).nullable().optional(),
  widthPx: z.number().int().positive().nullable().optional(),
  heightPx: z.number().int().positive().nullable().optional(),
  hasThumbnail: z.boolean(),
  metadataStripped: z.boolean(),
});

/**
 * Points the record of a missing file at a new, already stored file. Returns the id of the
 * record that now holds the links (another one, when the collection already had that file).
 * A link marked shareable stays so only if the new file's metadata was removed.
 */
export function replaceMissingFile(db: Db, ctx: Context, attachmentId: string, input: unknown): string {
  const meta = parseInput(Replacement, input);
  const row = rowOf(db, ctx, attachmentId);
  if (meta.sha256 === row.sha256) return row.id;
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const other = t
      .select()
      .from(attachments)
      .where(
        and(
          eq(attachments.collectionId, ctx.collectionId),
          eq(attachments.sha256, meta.sha256),
          ne(attachments.id, row.id),
        ),
      )
      .get();
    let keep = row.id;
    if (other) {
      // The collection already has this file: its record takes the links (out of the trash
      // if it was there), and this one goes.
      keep = other.id;
      // Each link moves to that record, unless that record is already on the same target: then
      // the target keeps its existing link (a payment's receipt reference follows it, and so
      // does being the main photo) and this one goes, so nothing shows twice.
      const theirs = t.select().from(attachmentLinks).where(eq(attachmentLinks.attachmentId, other.id)).all();
      for (const l of t.select().from(attachmentLinks).where(eq(attachmentLinks.attachmentId, row.id)).all()) {
        const key = TARGET_KEYS.find((k) => l[k] !== null);
        const twin = key ? theirs.find((x) => x[key] === l[key]) : undefined;
        if (!twin) {
          t.update(attachmentLinks).set({ attachmentId: other.id }).where(eq(attachmentLinks.id, l.id)).run();
          continue;
        }
        t.update(payments).set({ receiptLinkId: twin.id }).where(eq(payments.receiptLinkId, l.id)).run();
        t.delete(attachmentLinks).where(eq(attachmentLinks.id, l.id)).run();
        if (l.isPrimary && !twin.isPrimary) {
          t.update(attachmentLinks).set({ isPrimary: true }).where(eq(attachmentLinks.id, twin.id)).run();
        }
      }
      t.update(importBatches)
        .set({ sourceAttachmentId: other.id })
        .where(eq(importBatches.sourceAttachmentId, row.id))
        .run();
      if (other.deletedAt !== null || row.deletedAt === null) {
        t.update(attachments)
          .set({ deletedAt: row.deletedAt === null ? null : other.deletedAt, version: other.version + 1 })
          .where(eq(attachments.id, other.id))
          .run();
      }
      t.delete(catalogPhotoSends).where(eq(catalogPhotoSends.attachmentId, row.id)).run();
      t.delete(attachments).where(eq(attachments.id, row.id)).run();
    } else {
      // The file is another picture now: what the catalog was told about the old one no longer applies.
      t.delete(catalogPhotoSends).where(eq(catalogPhotoSends.attachmentId, row.id)).run();
      t.update(attachments)
        .set({
          sha256: meta.sha256,
          sizeBytes: meta.sizeBytes,
          mimeType: meta.mimeType,
          widthPx: meta.widthPx ?? null,
          heightPx: meta.heightPx ?? null,
          hasThumbnail: meta.hasThumbnail,
          metadataStripped: meta.metadataStripped,
          version: row.version + 1,
          updatedAt: Date.now(),
        })
        .where(eq(attachments.id, row.id))
        .run();
    }
    if (!meta.metadataStripped) {
      t.update(attachmentLinks).set({ isShareable: false }).where(eq(attachmentLinks.attachmentId, keep)).run();
    }
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'attachments',
      targetId: keep,
      changes: { sha256: [row.sha256, meta.sha256], reason: [null, 'file_missing'] },
    });
    return keep;
  });
}

/**
 * Records that a missing file's bytes were put back (from an archive or an identical upload),
 * against every record of that file in the collection's history.
 */
export function recordFileRestored(db: Db, ctx: Context, attachmentId: string, source: 'archive' | 'upload'): void {
  const row = rowOf(db, ctx, attachmentId);
  writeAudit(db, {
    collectionId: ctx.collectionId,
    actor: ctx.actor,
    action: 'update',
    targetType: 'attachments',
    targetId: row.id,
    changes: { file: ['file_missing', 'restored'], source: [null, source] },
  });
}
