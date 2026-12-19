// §7 Files

import { ATTACHMENT_TAGS, CATALOG_PHOTO_STATES } from '@railtally/shared';
import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { collections, standardColumns } from './accounts.ts';
import { products } from './catalog.ts';
import { autoChecks, bool, createdAt, id, rule, updatedAt } from './helpers.ts';
import { items, modifications } from './holdings.ts';
import { orders, valuations } from './money.ts';

export const attachments = sqliteTable(
  'attachments',
  {
    ...standardColumns(),
    /** File lives at attachments/ab/cd/<sha256>. One receipt is stored once. */
    sha256: text().notNull(),
    sizeBytes: integer().notNull(),
    mimeType: text().notNull(),
    originalFilename: text(),
    widthPx: integer(),
    heightPx: integer(),
    hasThumbnail: bool(),
    /** EXIF/GPS removed. Core requires this before a link can be shareable. */
    metadataStripped: bool(),
  },
  (t) => [
    ...autoChecks('attachments', t),
    uniqueIndex('attachments_sha256_uq').on(t.collectionId, t.sha256),
    // Install-wide lookups by file (missing files: check, recover, history), 2026-12-09.
    index('attachments_sha256_idx').on(t.sha256),
  ],
);

const TARGETS = ['itemId', 'orderId', 'modificationId', 'productId', 'valuationId'] as const;

export const attachmentLinks = sqliteTable(
  'attachment_links',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    attachmentId: text()
      .notNull()
      .references(() => attachments.id),
    // Exactly one target. Separate columns so the database enforces the foreign keys.
    itemId: text().references(() => items.id),
    orderId: text().references(() => orders.id),
    modificationId: text().references(() => modifications.id),
    productId: text().references(() => products.id),
    valuationId: text().references(() => valuations.id),
    tag: text({ enum: ATTACHMENT_TAGS }).notNull().default('photo'),
    isPrimary: bool(),
    isShareable: bool(),
    caption: text(),
    sortOrder: integer().notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    ...autoChecks('attachment_links', t),
    rule(
      'attachment_links',
      'one_target',
      sql`(${sql.join(
        TARGETS.map((k) => sql`(${t[k]} is not null)`),
        sql` + `,
      )}) = 1`,
    ),
    index('attachment_links_attachment_idx').on(t.attachmentId),
    ...TARGETS.flatMap((k) => {
      const snake = k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      return [
        index(`attachment_links_${snake}_idx`).on(t[k]),
        // At most one primary photo per target.
        uniqueIndex(`attachment_links_${snake}_primary_uq`)
          .on(t[k])
          .where(sql`${t.isPrimary} = 1 and ${t[k]} is not null`),
      ];
    }),
  ],
);

/**
 * Photos of the collection's own items sent to the community catalog (data-model §13 2026-12-19,
 * docs/community-catalog.md §6.9). One row per photo and catalog product; the file itself stays
 * an attachment. A rejected photo's row may be replaced by a new send.
 */
export const catalogPhotoSends = sqliteTable(
  'catalog_photo_sends',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    productId: text()
      .notNull()
      .references(() => products.id),
    attachmentId: text()
      .notNull()
      .references(() => attachments.id),
    /** Chosen here, so a lost answer can be asked for again. */
    sendId: text().notNull(),
    /** The catalog's id for the photo (its answer to the send). */
    catalogPhotoId: text().notNull(),
    status: text({ enum: CATALOG_PHOTO_STATES }).notNull().default('pending'),
    /** The reviewer's note that came back. */
    note: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    ...autoChecks('catalog_photo_sends', t),
    uniqueIndex('catalog_photo_sends_uq').on(t.productId, t.attachmentId),
    index('catalog_photo_sends_attachment_idx').on(t.attachmentId),
  ],
);
