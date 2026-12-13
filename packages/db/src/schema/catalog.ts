// §4 Catalog — what manufacturers made

import { CATALOG_SEND_STATES, CATEGORIES, DATE_PRECISIONS, IDENTIFIER_KINDS, PRODUCT_SOURCES } from '@railtally/shared';
import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { collections, standardColumns } from './accounts.ts';
import {
  autoChecks,
  bool,
  createdAt,
  id,
  type JsonObject,
  json,
  moneyPair,
  referenceColumns,
  referenceExtras,
  rule,
} from './helpers.ts';
import { manufacturers, productLines, referenceValues, retailers, roadNames, scales } from './reference.ts';

export const products = sqliteTable(
  'products',
  {
    ...standardColumns(),
    category: text({ enum: CATEGORIES }).notNull(),
    manufacturerId: text().references(() => manufacturers.id),
    productLineId: text().references(() => productLines.id),
    catalogNumberRaw: text(),
    catalogNumberNorm: text(),
    scaleId: text().references(() => scales.id),
    name: text().notNull(),
    description: text(),
    prototypeModelId: text().references(() => referenceValues.id),
    carTypeId: text().references(() => referenceValues.id),
    /** Track: Kato Unitrack, Atlas Code 55… */
    trackSystemId: text().references(() => referenceValues.id),
    // As delivered
    factoryRoadNameId: text().references(() => roadNames.id),
    factoryRoadNumber: text(),
    /** The mark as lettered when it isn't the road name's own (Dow Chemical lettering, GATX mark). */
    factoryReportingMark: text(),
    factoryRoadNumberNorm: text(),
    factoryPaintSchemeId: text().references(() => referenceValues.id),
    releaseLabel: text(),
    releaseOn: text(),
    releasePrecision: text({ enum: DATE_PRECISIONS }),
    msrpMinor: integer(),
    msrpCurrency: text(),
    piecesPerPack: integer().notNull().default(1),
    isKit: bool(),
    /** A set's piece sold only in the set: it has no product number of its own (Ben, 2026-12-12). */
    soldOnlyInSet: bool(),
    /** Factory specs; shape per category is defined in core. */
    attributes: json<JsonObject>()
      .notNull()
      .$defaultFn(() => ({})),
    source: text({ enum: PRODUCT_SOURCES }).notNull().default('local'),
    communityId: text(),
    communityRevision: integer(),
    /** Licence and credit line of a community catalog product (CC BY needs the credit). */
    communityLicence: text(),
    communityCredit: text(),
    /** Field names overridden locally on a community product. */
    localOverrides: json<string[]>()
      .notNull()
      .$defaultFn(() => []),
    /**
     * The catalog's facts as last taken into this product (catalog shape, core
     * `CatalogFacts`), so a local change can be told from a change back (local_overrides).
     */
    communityFacts: json<JsonObject>(),
    // Sending to the community catalog (docs/community-catalog.md §6.2)
    catalogSendState: text({ enum: CATALOG_SEND_STATES }).notNull().default('none'),
    catalogSendStateAt: integer(),
    catalogSubmissionId: text(),
    /** A copy of what was sent, for the three-way compare after approval. */
    catalogSent: json<JsonObject>(),
    /** The reviewer's note that came back (a rejection's reason, what was corrected). */
    catalogReviewNote: text(),
    /** The last lookup answer and when it was asked: kept 7 days, forgotten when the product is saved. */
    catalogLookup: json<JsonObject>(),
    catalogLookupAt: integer(),
    /**
     * Catalog facts waiting for Apply / Keep mine (`CatalogFacts` field names): after linking to
     * the catalog's copy, or what a reviewer corrected before approving (§6.2). Null = none.
     */
    catalogOffers: json<string[]>(),
  },
  (t) => [
    ...autoChecks('products', t),
    moneyPair('products', t.msrpMinor, t.msrpCurrency),
    rule('products', 'pieces_per_pack', sql`${t.piecesPerPack} >= 1`),
    // Deliberately NOT unique: core warns about likely duplicates instead.
    index('products_catalog_idx').on(t.collectionId, t.manufacturerId, t.catalogNumberNorm),
    index('products_road_number_idx').on(t.collectionId, t.factoryRoadNumberNorm),
    index('products_community_idx').on(t.collectionId, t.communityId),
  ],
);

export const productIdentifiers = sqliteTable(
  'product_identifiers',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    productId: text()
      .notNull()
      .references(() => products.id),
    kind: text({ enum: IDENTIFIER_KINDS }).notNull(),
    value: text().notNull(),
    valueNorm: text().notNull(),
    retailerId: text().references(() => retailers.id),
    createdAt: createdAt(),
  },
  (t) => [
    ...autoChecks('product_identifiers', t),
    // Not unique: manufacturers reuse UPCs across road numbers.
    index('product_identifiers_value_idx').on(t.collectionId, t.valueNorm),
    index('product_identifiers_product_idx').on(t.productId),
  ],
);

/** What a pack, set or mixed track pack contains. */
export const productContents = sqliteTable(
  'product_contents',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    parentProductId: text()
      .notNull()
      .references(() => products.id),
    childProductId: text()
      .notNull()
      .references(() => products.id),
    quantity: integer().notNull().default(1),
    position: integer().notNull().default(0),
  },
  (t) => [
    uniqueIndex('product_contents_uq').on(t.parentProductId, t.childProductId),
    index('product_contents_child_idx').on(t.childProductId),
    rule('product_contents', 'not_self', sql`${t.parentProductId} <> ${t.childProductId}`),
    rule('product_contents', 'quantity', sql`${t.quantity} >= 1`),
  ],
);

/** Suggested corrections the person dismissed, per product, field and value (§6.2). */
export const catalogDismissedCorrections = sqliteTable(
  'catalog_dismissed_corrections',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    productId: text()
      .notNull()
      .references(() => products.id),
    /** A `CatalogFacts` field name (`roadNumber`, `roadNameKey`). */
    field: text().notNull(),
    /** The dismissed local value, JSON-encoded, so a later different value prompts again. */
    value: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('catalog_dismissed_corrections_uq').on(t.productId, t.field, t.value)],
);

// Series: schema hook only; no UI until the community phase.
export const series = sqliteTable(
  'series',
  {
    ...standardColumns(),
    ...referenceColumns(),
    manufacturerId: text().references(() => manufacturers.id),
    description: text(),
    communityId: text(),
  },
  (t) => [...autoChecks('series', t), ...referenceExtras('series', t)],
);

export const seriesEntries = sqliteTable(
  'series_entries',
  {
    id: id(),
    collectionId: text()
      .notNull()
      .references(() => collections.id),
    seriesId: text()
      .notNull()
      .references(() => series.id),
    position: integer().notNull(),
    label: text().notNull(),
    productId: text().references(() => products.id),
  },
  (t) => [index('series_entries_series_idx').on(t.seriesId, t.position)],
);
