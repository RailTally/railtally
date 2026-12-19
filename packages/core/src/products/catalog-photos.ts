// Sending photos of your own items to the community catalog (docs/community-catalog.md §6.9,
// data-model §13 2026-12-19). Nothing here calls the network or reads files: the server's
// catalog client sends the bytes and reports back here.
//
// Rules (maintainer, 2026-12-19):
//  - Only the person's own photos of their own items (never a photo on a modification, an order,
//    a receipt or a PDF), only for a product that is in the catalog (`community_id`).
//  - Never sent by default: each photo is picked, previewed and agreed to as CC0, one by one.
//  - Photos are reviewed by the catalog before anyone sees them; the answer comes back like a
//    product's does. A rejected photo may be sent again.
//  - The catalog strips all metadata again whatever we do, but the stored copy here is already
//    cleaned (data-model §13 2026-11-24), and `metadata_stripped` must be set to send.

import type { Db } from '@railtally/db';
import { attachmentLinks, attachments, catalogPhotoSends, items } from '@railtally/db/schema';
import type { CatalogPhotoState } from '@railtally/shared';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { productRow } from './product-facts.ts';

export const MAX_CATALOG_PHOTO_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export interface CatalogPhotoOption {
  attachmentId: string;
  itemId: string;
  sizeBytes: number;
  widthPx: number | null;
  heightPx: number | null;
  /** Null = not sent. */
  state: CatalogPhotoState | null;
  note: string | null;
  /** Whether it could be sent now, and if not, why not. */
  blocked: 'too_big' | 'not_cleaned' | 'waiting' | 'approved' | 'removed' | null;
}

export interface CatalogPhotoCard {
  /** The catalog's id for the product, or null when the product isn't in the catalog. */
  catalogId: string | null;
  photos: CatalogPhotoOption[];
}

/** Photos of this product's own items: tag `photo`, an image the catalog takes, not in the trash. */
export function catalogPhotoCard(db: Db, collectionId: string, productId: string): CatalogPhotoCard {
  const p = productRow(db, collectionId, productId);
  if (p.deletedAt !== null || p.source !== 'community' || !p.communityId) return { catalogId: null, photos: [] };
  const rows = db
    .select({
      attachmentId: attachments.id,
      itemId: attachmentLinks.itemId,
      sizeBytes: attachments.sizeBytes,
      widthPx: attachments.widthPx,
      heightPx: attachments.heightPx,
      mimeType: attachments.mimeType,
      cleaned: attachments.metadataStripped,
    })
    .from(attachmentLinks)
    .innerJoin(attachments, eq(attachments.id, attachmentLinks.attachmentId))
    .innerJoin(items, eq(items.id, attachmentLinks.itemId))
    .where(
      and(
        eq(items.productId, productId),
        eq(items.collectionId, collectionId),
        isNull(items.deletedAt),
        isNull(attachments.deletedAt),
        eq(attachmentLinks.tag, 'photo'),
      ),
    )
    .orderBy(asc(attachmentLinks.createdAt), asc(attachmentLinks.id))
    .all()
    .filter((r) => IMAGE_TYPES.includes(r.mimeType));
  const sent = new Map(
    db
      .select()
      .from(catalogPhotoSends)
      .where(and(eq(catalogPhotoSends.productId, productId), eq(catalogPhotoSends.collectionId, collectionId)))
      .all()
      .map((s) => [s.attachmentId, s]),
  );
  const seen = new Set<string>();
  const photos: CatalogPhotoOption[] = [];
  for (const r of rows) {
    if (seen.has(r.attachmentId) || !r.itemId) continue;
    seen.add(r.attachmentId);
    const s = sent.get(r.attachmentId);
    const state = s?.status ?? null;
    photos.push({
      attachmentId: r.attachmentId,
      itemId: r.itemId,
      sizeBytes: r.sizeBytes,
      widthPx: r.widthPx,
      heightPx: r.heightPx,
      state,
      note: s?.note ?? null,
      blocked:
        state === 'pending'
          ? 'waiting'
          : state === 'approved'
            ? 'approved'
            : state === 'removed'
              ? 'removed' // the catalog took it down and never takes the same file again
              : r.sizeBytes > MAX_CATALOG_PHOTO_BYTES
                ? 'too_big'
                : r.cleaned
                  ? null
                  : 'not_cleaned',
    });
  }
  return { catalogId: p.communityId, photos };
}

/** What the server needs to send one photo (throws with the reason when it can't go). */
export function catalogPhotoToSend(
  db: Db,
  collectionId: string,
  productId: string,
  attachmentId: string,
): { catalogId: string; sha256: string } {
  const card = catalogPhotoCard(db, collectionId, productId);
  if (!card.catalogId) throw new CoreError('validation_failed', msg('catalogPhotos.notLinked'));
  const photo = card.photos.find((x) => x.attachmentId === attachmentId);
  if (!photo) throw new CoreError('validation_failed', msg('catalogPhotos.notAPhoto'));
  if (photo.blocked === 'too_big') throw new CoreError('validation_failed', msg('catalogPhotos.tooBig'));
  if (photo.blocked === 'not_cleaned') throw new CoreError('validation_failed', msg('catalogPhotos.notCleaned'));
  if (photo.blocked === 'removed') throw new CoreError('validation_failed', msg('catalogPhotos.removed'));
  if (photo.blocked) throw new CoreError('validation_failed', msg('catalogPhotos.alreadySent'));
  const a = db.select({ sha256: attachments.sha256 }).from(attachments).where(eq(attachments.id, attachmentId)).get();
  if (!a) throw new CoreError('not_found', msg('catalogPhotos.notAPhoto'));
  return { catalogId: card.catalogId, sha256: a.sha256 };
}

/** The catalog took the photo: remember it (a rejected photo's row is replaced by the new send). */
export function recordPhotoSent(
  db: Db,
  ctx: Context,
  productId: string,
  attachmentId: string,
  sent: { sendId: string; catalogPhotoId: string; status: CatalogPhotoState },
): void {
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    t.delete(catalogPhotoSends)
      .where(
        and(
          eq(catalogPhotoSends.productId, productId),
          eq(catalogPhotoSends.attachmentId, attachmentId),
          eq(catalogPhotoSends.collectionId, ctx.collectionId),
        ),
      )
      .run();
    const row = t
      .insert(catalogPhotoSends)
      .values({
        collectionId: ctx.collectionId,
        productId,
        attachmentId,
        sendId: sent.sendId,
        catalogPhotoId: sent.catalogPhotoId,
        status: sent.status,
      })
      .returning({ id: catalogPhotoSends.id })
      .get();
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'create',
      targetType: 'catalog_photo_sends',
      targetId: row.id,
      changes: { attachmentId: [null, attachmentId], status: [null, sent.status] },
    });
  });
}

/** Photos waiting for the catalog's answer, for this product. */
export function waitingPhotoSends(
  db: Db,
  collectionId: string,
  productId: string,
): { id: string; catalogPhotoId: string }[] {
  return db
    .select({ id: catalogPhotoSends.id, catalogPhotoId: catalogPhotoSends.catalogPhotoId })
    .from(catalogPhotoSends)
    .where(
      and(
        eq(catalogPhotoSends.collectionId, collectionId),
        eq(catalogPhotoSends.productId, productId),
        eq(catalogPhotoSends.status, 'pending'),
      ),
    )
    .all();
}

/** The catalog's answer to a waiting photo. */
export function recordPhotoStatus(
  db: Db,
  ctx: Context,
  sendRowId: string,
  answer: { status: CatalogPhotoState; note: string | null },
): void {
  const row = db
    .select()
    .from(catalogPhotoSends)
    .where(and(eq(catalogPhotoSends.id, sendRowId), eq(catalogPhotoSends.collectionId, ctx.collectionId)))
    .get();
  if (!row || row.status === answer.status) return;
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    t.update(catalogPhotoSends)
      .set({ status: answer.status, note: answer.note })
      .where(eq(catalogPhotoSends.id, row.id))
      .run();
    writeAudit(t, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'catalog_photo_sends',
      targetId: row.id,
      changes: { status: [row.status, answer.status] },
    });
  });
}
