// Moving and giving away items between collections (decided 2026-11-28). One "transfer
// package" describes the chosen items with what comes along; it is applied to the target
// collection, either straight away (another collection on this install) or later from a file
// (another RailTally install; the server zips the package with its photo files).
//
//  - Lists are per collection, so every list entry an item uses (maker, road name, scale,
//    car type, location, tags...) is matched in the target: same seed entry (global key)
//    first, then the same name in the same scope, else it's created there. Catalog entries
//    are matched by maker + catalog number (or maker + name), else copied.
//  - What comes along is chosen per transfer: photos and files, details and condition, values
//    and history (valuations, modifications, status and date history), and what you paid.
//    Orders and receipts never move; a price that came from an order travels as the item's
//    own price.
//  - Sets move whole (a set takes its items; one item out of a set can't go alone).
//  - The original: "move" puts it in this collection's trash (restorable), and is refused
//    for anything on an order or sale here; "give_away" marks it Given away (owned items only)
//    and keeps its cost and history; "copy" (file export only) leaves it as it is.
//  - New ids everywhere in the target; each copied item records where it came from in its
//    history ("Moved from …" / "Given by …").

import type { Db } from '@railtally/db';
import {
  attachmentLinks,
  attachments,
  auditLog,
  collections,
  itemElectronics,
  itemEquipment,
  itemEvents,
  itemLocomotive,
  itemStructure,
  items,
  itemTags,
  modifications,
  newId,
  orderLines,
  orders,
  productContents,
  productIdentifiers,
  products,
  referenceValues,
  setTrackLines,
  trackMovements,
  valuations,
} from '@railtally/db/schema';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { loadIdsLeftBehind } from '../items/mounts.ts';
import { changeItemStatus, deleteItem, getItem, unlinkLoads } from '../items/service.ts';
import { sendSetTrack, takeBackSetTrack } from '../items/sets.ts';
import { msg, messageText as T } from '../messages.ts';
import { itemCost } from '../orders/cost.ts';
import { addIdentifier, createProduct, getProduct, setProductContents } from '../products/service.ts';
import { isReferenceKind, kindDef, type ReferenceKind, TABLE_KINDS } from '../reference/registry.ts';
import { createReference, followMerges, getReference, resolveReference } from '../reference/service.ts';
import { reindexItems } from '../search.ts';
import {
  bad,
  checkWholePacks,
  cleanDetails,
  cleanEvent,
  cleanItemRow,
  cleanModification,
  cleanMovements,
  cleanProduct,
  cleanSetTrack,
  cleanValuation,
  LinkFields,
} from './clean.ts';

export interface TransferInclude {
  /** Item photos and documents (and those on copied modifications and values). */
  photos: boolean;
  /** Category details, condition, box, packaging, location, notes, serial number, tags. */
  details: boolean;
  /** Valuations, modifications, and the status / expected-date history. */
  history: boolean;
  /** What was paid: price, estimated cost, how it was acquired and when. */
  paid: boolean;
}

export const INCLUDE_ALL: TransferInclude = { photos: true, details: true, history: true, paid: true };

export type TransferMode = 'move' | 'give_away' | 'copy';

interface TransferRef {
  kind: ReferenceKind;
  name: string;
  globalKey: string | null;
  aliases: string[];
  /** The kind's own fields; links (maker, parent) hold the source entry's id. */
  fields: Record<string, unknown>;
}

export interface TransferFile {
  sha256: string;
  sizeBytes: number;
  mimeType: string;
  originalFilename: string | null;
  widthPx: number | null;
  heightPx: number | null;
  hasThumbnail: boolean;
  metadataStripped: boolean;
}

interface TransferLink {
  sha256: string;
  tag: string;
  caption: string | null;
  isPrimary: boolean;
  isShareable: boolean;
  sortOrder: number;
}

type Row = Record<string, unknown>;

interface TransferItem {
  /** The item's id where it came from (links sets and mounted items inside the package). */
  sourceId: string;
  row: Row;
  details: Record<string, Row>;
  tagIds: string[];
  valuations: (Row & { photos?: TransferLink[] })[];
  modifications: (Row & { photos?: TransferLink[] })[];
  events: Row[];
  movements: Row[];
  setTrack: Row[];
  photos: TransferLink[];
}

export interface TransferPackage {
  format: 'railtally-transfer';
  version: 1;
  exportedAt: number;
  from: { collectionName: string };
  mode: TransferMode;
  include: TransferInclude;
  references: Record<string, TransferRef>;
  products: Record<string, Row & { identifiers: Row[]; contents: Row[] }>;
  items: TransferItem[];
  files: TransferFile[];
}

const DETAIL_TABLES = {
  equipment: itemEquipment,
  locomotive: itemLocomotive,
  structure: itemStructure,
  electronics: itemElectronics,
} as const;

/** Item columns that belong to "details and condition". */
const DETAIL_COLUMNS = [
  'isWeathered',
  'conditionGrade',
  'conditionNote',
  'packagingTypeId',
  'boxConditionGrade',
  'locationId',
  'serialNumber',
  'boxBarcode',
  'notes',
  'customFields',
] as const;
/**
 * A price that came from orders, as the item's own price (orders don't move). Counted track is
 * bought on any number of orders, and may also have a price typed before them: all of it
 * counts. One currency is summed as it is; mixed currencies travel as the base-currency total
 * (never mixed in one row, rule 5; Antigravity review C5). `unknown` when a rate is missing, so
 * they can't be totalled; null when no order bought it.
 */
function paidFromOrders(
  db: Db,
  collectionId: string,
  itemId: string,
  lot: boolean,
): { amountMinor: number; currency: string } | 'unknown' | null {
  const cost = itemCost(db, collectionId, itemId);
  const parts = cost.parts.filter((p) => p.source === 'purchase' || (lot && p.source === 'price_paid'));
  if (!parts.some((p) => p.source === 'purchase')) return null;
  const currencies = new Set(parts.map((p) => p.currency));
  let total: number;
  let currency: string;
  if (currencies.size === 1) {
    total = parts.reduce((a, p) => a + p.amountMinor, 0);
    currency = parts[0]?.currency ?? cost.currency;
  } else {
    if (parts.some((p) => p.baseMinor === null)) return 'unknown';
    total = parts.reduce((a, p) => a + (p.baseMinor ?? 0), 0);
    currency = cost.currency;
  }
  return total > 0 ? { amountMinor: total, currency } : null;
}

/** Item columns that belong to "what you paid". */
const PAID_COLUMNS = [
  'acquisitionType',
  'acquiredOn',
  'acquiredPrecision',
  'costStatus',
  'pricePaidMinor',
  'pricePaidCurrency',
  'estimatedCostMinor',
  'estimatedCostCurrency',
] as const;
/** Never copied: ids, ownership and bookkeeping. */
const DROP = new Set([
  'id',
  'collectionId',
  'createdAt',
  'updatedAt',
  'createdBy',
  'version',
  'deletedAt',
  'ownerMemberId',
]);

const strip = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([k]) => !DROP.has(k)));

function groupSizeOf(db: Db, groupId: string): number {
  return db.select({ id: trackMovements.id }).from(trackMovements).where(eq(trackMovements.groupId, groupId)).all()
    .length;
}

/**
 * An opened variety pack's entries keep their link (and so the pieces' share of its cost, §13
 * 2026-12-11 T5) only when every entry of that opening came over (the file says how many it
 * had) and they are what an opening records: one entry taking packs out of a lot, the rest
 * bringing pieces into Loose of other lots, one each. Otherwise (part of it left behind, an
 * older file, a file edited by hand) the link is cleared, and those pieces' cost is unknown, as
 * before (Codex reviews of 5be90c8, f847b4f and 56aab3a).
 */
function keepPackGroupIfWhole(db: Db, groupId: string, expected: number | null): void {
  const rows = db.select().from(trackMovements).where(eq(trackMovements.groupId, groupId)).all();
  // What openTrackPacks records: whole packs out of Sealed or Opened packs, unflagged, and the
  // pieces into Loose, unflagged.
  const packs = rows.filter(
    (r) => (r.fromBucket === 'sealed' || r.fromBucket === 'used_pack') && r.fromFlag === 'none' && r.toBucket === null,
  );
  const out = rows.filter((r) => r.fromBucket === null && r.toBucket === 'loose' && r.toFlag === 'none');
  const whole =
    expected !== null &&
    rows.length === expected &&
    rows.every((r) => r.reason === 'open_pack') &&
    packs.length === 1 &&
    out.length === rows.length - 1 &&
    out.length > 0 &&
    new Set(rows.map((r) => r.itemId)).size === rows.length;
  if (!whole) db.update(trackMovements).set({ groupId: null }).where(eq(trackMovements.groupId, groupId)).run();
}

// --- Building a package --------------------------------------------------------------

/** Which list an id belongs to, by looking it up (tables first, then the simple lists). */
function findReference(db: Db, collectionId: string, id: string): { kind: ReferenceKind; row: Row } | null {
  for (const kind of TABLE_KINDS) {
    const t = kindDef(kind).table as typeof referenceValues;
    const row = db
      .select()
      .from(t)
      .where(and(eq(t.id, id), eq(t.collectionId, collectionId)))
      .get() as Row | undefined;
    if (row) return { kind, row };
  }
  const row = db
    .select()
    .from(referenceValues)
    .where(and(eq(referenceValues.id, id), eq(referenceValues.collectionId, collectionId)))
    .get();
  if (row && isReferenceKind(row.listKey)) return { kind: row.listKey, row: row as unknown as Row };
  return null;
}

class PackageBuilder {
  readonly pkg: TransferPackage;
  private readonly files = new Map<string, TransferFile>();
  private readonly db: Db;
  private readonly collectionId: string;

  constructor(db: Db, collectionId: string, collectionName: string, mode: TransferMode, include: TransferInclude) {
    this.db = db;
    this.collectionId = collectionId;
    this.pkg = {
      format: 'railtally-transfer',
      version: 1,
      exportedAt: Date.now(),
      from: { collectionName },
      mode,
      include,
      references: {},
      products: {},
      items: [],
      files: [],
    };
  }

  /** Adds a list entry (and whatever it links to). Returns the id, or null if it isn't one. */
  ref(id: unknown): string | null {
    if (typeof id !== 'string' || !id) return null;
    if (this.pkg.references[id]) return id;
    const found = findReference(this.db, this.collectionId, id);
    if (!found) return null;
    const def = kindDef(found.kind);
    const fields: Row = {};
    for (const key of Object.keys(def.fields.shape)) {
      // Empty fields are left out (create schemas don't all take null).
      if (found.row[key] === undefined || found.row[key] === null) continue;
      fields[key] = found.row[key];
    }
    this.pkg.references[id] = {
      kind: found.kind,
      name: found.row.name as string,
      globalKey: (found.row.globalKey as string | null) ?? null,
      aliases: (found.row.aliases as string[]) ?? [],
      fields,
    };
    for (const link of Object.keys(def.links)) this.ref(fields[link]);
    return id;
  }

  product(id: string | null): void {
    if (!id || this.pkg.products[id]) return;
    const p = this.db.select().from(products).where(eq(products.id, id)).get();
    if (!p) return;
    for (const k of [
      'manufacturerId',
      'productLineId',
      'scaleId',
      'prototypeModelId',
      'carTypeId',
      'trackSystemId',
      'factoryRoadNameId',
      'factoryPaintSchemeId',
    ] as const) {
      this.ref(p[k]);
    }
    const identifiers = this.db.select().from(productIdentifiers).where(eq(productIdentifiers.productId, id)).all();
    for (const i of identifiers) this.ref(i.retailerId);
    const contents = this.db.select().from(productContents).where(eq(productContents.parentProductId, id)).all();
    this.pkg.products[id] = {
      ...strip(p as unknown as Row),
      identifiers: identifiers.map((i) => strip(i as unknown as Row)),
      contents: contents.map((c) => strip(c as unknown as Row)),
    };
    for (const c of contents) this.product(c.childProductId);
  }

  photos(column: 'itemId' | 'modificationId' | 'valuationId', id: string): TransferLink[] {
    if (!this.pkg.include.photos) return [];
    const rows = this.db
      .select({ link: attachmentLinks, file: attachments })
      .from(attachmentLinks)
      .innerJoin(attachments, eq(attachments.id, attachmentLinks.attachmentId))
      .where(eq(attachmentLinks[column], id))
      .all();
    return rows.map(({ link, file }) => {
      this.files.set(file.sha256, {
        sha256: file.sha256,
        sizeBytes: file.sizeBytes,
        mimeType: file.mimeType,
        originalFilename: file.originalFilename,
        widthPx: file.widthPx,
        heightPx: file.heightPx,
        hasThumbnail: file.hasThumbnail,
        metadataStripped: file.metadataStripped,
      });
      return {
        sha256: file.sha256,
        tag: link.tag,
        caption: link.caption,
        isPrimary: link.isPrimary,
        isShareable: link.isShareable,
        sortOrder: link.sortOrder,
      };
    });
  }

  item(id: string): void {
    const { db } = this;
    const inc = this.pkg.include;
    const raw = db.select().from(items).where(eq(items.id, id)).get() as unknown as Row;
    const row = strip(raw);
    if (!inc.details) for (const k of DETAIL_COLUMNS) delete row[k];
    if (!inc.paid) for (const k of PAID_COLUMNS) delete row[k];
    else if (row.pricePaidMinor == null || raw.trackingMode === 'lot') {
      const paid = paidFromOrders(db, this.collectionId, id, raw.trackingMode === 'lot');
      if (paid === 'unknown') {
        // The orders can't be totalled (a rate is missing) and don't travel: a typed price
        // alone would understate what was paid, so the cost goes as unknown (Codex review F4).
        row.pricePaidMinor = null;
        row.pricePaidCurrency = null;
        row.costStatus = 'unknown';
      } else if (paid) {
        row.pricePaidMinor = paid.amountMinor;
        row.pricePaidCurrency = paid.currency;
        row.costStatus = 'paid';
      }
    }
    this.product(raw.productId as string | null);
    for (const k of [
      'deliveredRoadNameId',
      'currentRoadNameId',
      'currentPaintSchemeId',
      'packagingTypeId',
      'locationId',
    ]) {
      this.ref(row[k]);
    }
    const details: Record<string, Row> = {};
    if (inc.details) {
      for (const [key, table] of Object.entries(DETAIL_TABLES)) {
        const d = db.select().from(table).where(eq(table.itemId, id)).get() as Row | undefined;
        if (!d) continue;
        const { itemId: _drop, ...rest } = d;
        for (const [k, v] of Object.entries(rest)) if (k.endsWith('Id')) this.ref(v);
        details[key] = rest;
      }
    }
    const tagIds = inc.details
      ? db
          .select({ tagId: itemTags.tagId })
          .from(itemTags)
          .where(eq(itemTags.itemId, id))
          .all()
          .map((t) => t.tagId)
          .filter((t) => this.ref(t))
      : [];
    const vals = inc.history
      ? db
          .select()
          .from(valuations)
          .where(and(eq(valuations.itemId, id), isNull(valuations.deletedAt)))
          .all()
          .map((v) => ({ ...strip(v as unknown as Row), photos: this.photos('valuationId', v.id) }))
      : [];
    const mods = inc.history
      ? db
          .select()
          .from(modifications)
          .where(and(eq(modifications.itemId, id), isNull(modifications.deletedAt)))
          .all()
          .map((m) => {
            for (const c of m.changes as { before: unknown; after: unknown }[]) {
              this.ref(c.before);
              this.ref(c.after);
            }
            return {
              ...strip(m as unknown as Row),
              performedByMemberId: null,
              sourceOrderLineId: null,
              photos: this.photos('modificationId', m.id),
            };
          })
      : [];
    const events = inc.history
      ? db
          .select()
          .from(itemEvents)
          .where(eq(itemEvents.itemId, id))
          .all()
          .map((e) => ({ ...strip(e as unknown as Row), actorUserId: null }))
      : [];
    const movements = db
      .select()
      .from(trackMovements)
      .where(eq(trackMovements.itemId, id))
      // In the order they were recorded (ids are UUIDv7), as the track service checked them.
      .orderBy(asc(trackMovements.createdAt), asc(trackMovements.id))
      .all()
      .map((m) => ({
        ...strip(m as unknown as Row),
        orderLineId: null,
        // How many entries the opening it belongs to had, so the other side can tell whether
        // the whole opening came over (Codex review of 56aab3a).
        ...(m.groupId ? { groupSize: groupSizeOf(db, m.groupId) } : {}),
      }));
    const setTrack = db
      .select()
      .from(setTrackLines)
      .where(eq(setTrackLines.packItemId, id))
      .all()
      .map((s) => {
        this.product(s.productId);
        return strip(s as unknown as Row);
      });
    this.pkg.items.push({
      sourceId: id,
      row,
      details,
      tagIds,
      valuations: vals,
      modifications: mods,
      events,
      movements,
      setTrack,
      photos: this.photos('itemId', id),
    });
  }

  finish(): TransferPackage {
    this.pkg.files = [...this.files.values()];
    return this.pkg;
  }
}

/** The chosen items plus the items inside any chosen set. Refuses one item out of a set. */
function expandSelection(db: Db, collectionId: string, itemIds: string[]): string[] {
  const chosen = new Set(itemIds);
  const rows = itemIds.length
    ? db
        .select({ id: items.id, partOf: items.partOfItemId, deletedAt: items.deletedAt })
        .from(items)
        .where(and(eq(items.collectionId, collectionId), inArray(items.id, itemIds)))
        .all()
    : [];
  if (rows.length !== chosen.size || rows.some((r) => r.deletedAt !== null)) {
    throw new CoreError('not_found', msg('transfer.someThoseItemsCollection'));
  }
  for (const r of rows) {
    if (r.partOf && !chosen.has(r.partOf)) {
      throw new CoreError('validation_failed', msg('transfer.itemPartSetMove'), {
        itemId: r.id,
      });
    }
  }
  const children = db
    .select({ id: items.id })
    .from(items)
    .where(and(inArray(items.partOfItemId, [...chosen]), isNull(items.deletedAt)))
    .all()
    .map((r) => r.id);
  return [...new Set([...itemIds, ...children])];
}

/** Builds the package for these items (the server zips it with the photo files for export). */
export function buildTransferPackage(
  db: Db,
  collectionId: string,
  itemIds: string[],
  opts: { mode: TransferMode; include: TransferInclude },
): TransferPackage {
  if (itemIds.length === 0) throw new CoreError('validation_failed', msg('transfer.pickLeastOneItem'));
  const collection = db
    .select({ name: collections.name })
    .from(collections)
    .where(eq(collections.id, collectionId))
    .get();
  const builder = new PackageBuilder(
    db,
    collectionId,
    collection?.name ?? 'another collection',
    opts.mode,
    opts.include,
  );
  // Sets first, so their items can point at them when applied.
  const all = expandSelection(db, collectionId, itemIds);
  const parents = db
    .select({ id: items.id, partOf: items.partOfItemId })
    .from(items)
    .where(inArray(items.id, all))
    .all();
  const order = [...parents.filter((p) => !p.partOf), ...parents.filter((p) => p.partOf)].map((p) => p.id);
  for (const id of order) builder.item(id);
  return builder.finish();
}

// --- Applying a package ----------------------------------------------------------------

export interface TransferResult {
  itemIds: string[];
  createdReferences: number;
  createdProducts: number;
}

// The shape of a package read from a file (L2 review A3). The rows inside are checked on apply
// with the same rules as a normal create (clean.ts, Codex review 2026-12-08 #13); ids and
// bookkeeping columns are never taken from them, so a file can't choose them.
const RowSchema = z.record(z.string(), z.unknown());
const LinkSchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  ...LinkFields,
  isPrimary: z.boolean(),
  isShareable: z.boolean(),
});
const WithPhotos = z.looseObject({ photos: z.array(LinkSchema).optional() });
const PackageSchema = z.object({
  format: z.literal('railtally-transfer'),
  version: z.literal(1),
  exportedAt: z.number(),
  from: z.object({ collectionName: z.string() }),
  mode: z.enum(['move', 'give_away', 'copy']),
  include: z.object({ photos: z.boolean(), details: z.boolean(), history: z.boolean(), paid: z.boolean() }),
  references: z.record(
    z.string(),
    z.object({
      kind: z.string().refine(isReferenceKind),
      name: z.string(),
      globalKey: z.string().nullable(),
      aliases: z.array(z.string()),
      fields: RowSchema,
    }),
  ),
  products: z.record(z.string(), z.looseObject({ identifiers: z.array(RowSchema), contents: z.array(RowSchema) })),
  items: z.array(
    z.object({
      sourceId: z.string().min(1),
      row: RowSchema,
      details: z.record(z.string(), RowSchema),
      tagIds: z.array(z.string()),
      valuations: z.array(WithPhotos),
      modifications: z.array(WithPhotos),
      events: z.array(RowSchema),
      movements: z.array(RowSchema),
      setTrack: z.array(RowSchema),
      photos: z.array(LinkSchema),
    }),
  ),
  files: z.array(
    z.object({
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      sizeBytes: z.number(),
      mimeType: z.string(),
      originalFilename: z.string().nullable(),
      widthPx: z.number().nullable(),
      heightPx: z.number().nullable(),
      hasThumbnail: z.boolean(),
      metadataStripped: z.boolean(),
    }),
  ),
});

/** Checks the shape of a package read from a file before anything is written. */
export function parseTransferPackage(value: unknown): TransferPackage {
  const parsed = PackageSchema.safeParse(value);
  if (!parsed.success) throw new CoreError('validation_failed', msg('transfer.isnTRailtallyItems'));
  if (parsed.data.items.length === 0) throw new CoreError('validation_failed', msg('transfer.fileHasItems'));
  return parsed.data as TransferPackage;
}

/**
 * Adds the package's items to `ctx.collectionId`. `localFile` gives a photo's file as stored on
 * this install, or null when it isn't here. On the same install that's the package's own entry;
 * for a file from another install the server processes each photo first (stripping metadata,
 * which changes its sha256) and passes what it stored, so nothing about a file is taken on trust.
 * Runs in one transaction.
 */
export function applyTransferPackage(
  db: Db,
  ctx: Context,
  pkg: TransferPackage,
  localFile: (sha256: string) => TransferFile | null = (sha) => pkg.files.find((f) => f.sha256 === sha) ?? null,
): TransferResult {
  const target = ctx.collectionId;
  // Every row is checked before anything is written (a bad file adds nothing). Each item's id
  // appears once, and a set's pieces come after the set, which is in the file: otherwise links
  // would quietly go to the wrong item or nowhere (Codex adversarial review 2026-12-09, batch 4).
  // RailTally writes files this way; one that isn't was edited or damaged. (A mounted item's host
  // may be left out of a file on purpose: that link is simply dropped.)
  const seenIds = new Set<string>();
  const clean = pkg.items.map((it, i) => {
    const n = i + 1;
    const item = cleanItemRow(it.row, n);
    if (seenIds.has(it.sourceId)) bad(n, 'sourceId');
    seenIds.add(it.sourceId);
    if (item.mountedOnItemId === it.sourceId) bad(n, 'row.mountedOnItemId');
    if (item.partOfItemId && (item.partOfItemId === it.sourceId || !seenIds.has(item.partOfItemId as string))) {
      bad(n, 'row.partOfItemId');
    }
    // Pieces are counted only for track lots (the Track page refuses others).
    if (it.movements.length > 0 && item.columns.trackingMode !== 'lot') bad(n, 'movements');
    return {
      item,
      details: cleanDetails(item.columns.category as string, item.columns.role, it.details, n),
      valuations: it.valuations.map((v, j) => ({ values: cleanValuation(v, n, j), photos: v.photos })),
      modifications: it.modifications.map((m, j) => ({ values: cleanModification(m, n, j), photos: m.photos })),
      events: it.events.map((e, j) => cleanEvent(e, n, j)),
      movements: cleanMovements(it.movements, n),
      setTrack: it.setTrack.map((t, j) => cleanSetTrack(t, n, j)),
    };
  });
  const cleanProducts = new Map(Object.entries(pkg.products).map(([srcId, p]) => [srcId, cleanProduct(srcId, p)]));
  let createdReferences = 0;
  let createdProducts = 0;
  const refMap = new Map<string, string>();
  const productMap = new Map<string, string>();
  const itemMap = new Map<string, string>();
  const fileMap = new Map<string, string>();

  const mapRef = (srcId: unknown): string | null => {
    if (typeof srcId !== 'string' || !srcId) return null;
    const hit = refMap.get(srcId);
    if (hit) return hit;
    const r = pkg.references[srcId];
    if (!r) return null;
    const def = kindDef(r.kind);
    const fields: Row = { ...r.fields };
    for (const link of Object.keys(def.links)) {
      if (fields[link] !== undefined && fields[link] !== null) fields[link] = mapRef(fields[link]);
    }
    let found: { id: string } | null | undefined = null;
    if (r.globalKey) {
      const t = def.table as typeof referenceValues;
      const seeded = db
        .select({ id: t.id })
        .from(t)
        .where(and(eq(t.collectionId, target), eq(t.globalKey, r.globalKey), isNull(t.deletedAt)))
        .get();
      // A seed entry merged into another keeps its key: use the one it was merged into
      // (pre-beta review 7e). Null when that one is in the trash: matched by name below.
      found = seeded ? followMerges(db, target, r.kind, getReference(db, target, r.kind, seeded.id)) : null;
    }
    if (!found) {
      const scope =
        def.uniqueScope === 'manufacturer'
          ? (fields.manufacturerId as string | null)
          : def.uniqueScope === 'parent'
            ? ((fields.parentId as string | null) ?? null)
            : undefined;
      found = resolveReference(db, target, r.kind, r.name, scope);
    }
    if (!found) {
      found = createReference(db, ctx, r.kind, { name: r.name, aliases: r.aliases, ...fields });
      createdReferences++;
    }
    refMap.set(srcId, found.id);
    return found.id;
  };
  const mapAny = (v: unknown): unknown => (typeof v === 'string' && pkg.references[v] ? mapRef(v) : v);

  const mapProduct = (srcId: unknown): string | null => {
    if (typeof srcId !== 'string' || !srcId) return null;
    const hit = productMap.get(srcId);
    if (hit) return hit;
    const p = cleanProducts.get(srcId);
    if (!p) return null;
    const { input } = p;
    const manufacturerId = mapRef(input.manufacturerId);
    // Same maker + catalog number, else same maker + name; same category either way (an item is
    // of its product's category, and makers reuse numbers across kinds: pre-beta review 7e).
    const existing = db
      .select({ id: products.id })
      .from(products)
      .where(
        and(
          eq(products.collectionId, target),
          isNull(products.deletedAt),
          manufacturerId ? eq(products.manufacturerId, manufacturerId) : isNull(products.manufacturerId),
          eq(products.category, input.category),
          p.catalogNorm ? eq(products.catalogNumberNorm, p.catalogNorm) : eq(products.name, input.name),
        ),
      )
      .get();
    let id = existing?.id;
    if (!id) {
      const { product } = createProduct(db, ctx, {
        ...input,
        manufacturerId,
        productLineId: mapRef(input.productLineId),
        scaleId: mapRef(input.scaleId),
        prototypeModelId: mapRef(input.prototypeModelId),
        carTypeId: mapRef(input.carTypeId),
        trackSystemId: mapRef(input.trackSystemId),
        factoryRoadNameId: mapRef(input.factoryRoadNameId),
        factoryPaintSchemeId: mapRef(input.factoryPaintSchemeId),
      });
      id = product.id;
      createdProducts++;
      // Checked and normalized like adding a barcode by hand.
      for (const ident of p.identifiers) {
        addIdentifier(db, ctx, id, { ...ident, retailerId: mapRef(ident.retailerId) });
      }
    }
    productMap.set(srcId, id);
    if (!existing && p.contents.length > 0) {
      // Through the catalog's own rule: no product in itself, none twice, no loops.
      const contents = p.contents
        .map((c) => ({ childProductId: mapProduct(c.childProductId), quantity: c.quantity }))
        .filter((c): c is { childProductId: string; quantity: number } => c.childProductId !== null);
      setProductContents(db, ctx, id, contents, { asInFile: true });
    }
    return id;
  };

  const mapFile = (f: TransferLink): string | null => {
    const hit = fileMap.get(f.sha256);
    if (hit) return hit;
    const meta = localFile(f.sha256);
    if (!meta) return null;
    const existing = db
      .select({ id: attachments.id })
      .from(attachments)
      .where(and(eq(attachments.collectionId, target), eq(attachments.sha256, meta.sha256)))
      .get();
    const id =
      existing?.id ??
      db
        .insert(attachments)
        .values({
          sha256: meta.sha256,
          sizeBytes: meta.sizeBytes,
          mimeType: meta.mimeType,
          originalFilename: meta.originalFilename?.slice(0, 255) ?? null,
          widthPx: meta.widthPx,
          heightPx: meta.heightPx,
          hasThumbnail: meta.hasThumbnail,
          metadataStripped: meta.metadataStripped,
          collectionId: target,
          createdBy: ctx.actor.userId ?? null,
        })
        .returning({ id: attachments.id })
        .get().id;
    if (existing) db.update(attachments).set({ deletedAt: null }).where(eq(attachments.id, id)).run();
    fileMap.set(f.sha256, id);
    stripped.set(f.sha256, meta.metadataStripped);
    return id;
  };
  const stripped = new Map<string, boolean>();
  const linkPhotos = (
    links: TransferLink[] | undefined,
    column: 'itemId' | 'modificationId' | 'valuationId',
    id: string,
  ) => {
    for (const l of links ?? []) {
      const attachmentId = mapFile(l);
      if (!attachmentId) continue;
      db.insert(attachmentLinks)
        .values({
          collectionId: target,
          attachmentId,
          [column]: id,
          tag: l.tag as never,
          caption: l.caption,
          isPrimary: l.isPrimary,
          // Only a file with its metadata stripped can be shared (privacy rule).
          isShareable: l.isShareable && (stripped.get(l.sha256) ?? false),
          sortOrder: l.sortOrder,
        })
        .run();
    }
  };

  const fromText = T(
    pkg.mode === 'give_away' ? 'transfer.givenBy' : pkg.mode === 'move' ? 'transfer.movedFrom' : 'transfer.copiedFrom',
    { name: pkg.from.collectionName },
  );
  const now = Date.now();
  /** Package item → the package item it's mounted on (a decoder in a loco). */
  const mountedOn = new Map<string, string>();
  const setsToSend: string[] = [];
  /** The file's movement group ids → fresh ones here, the same for every entry of one group. */
  const groupIds = new Map<string, string>();
  /** New group id → how many entries it had where it came from; null when entries disagree or don't say. */
  const groupSizes = new Map<string, number | null>();
  const newGroupId = (old: string) => {
    const known = groupIds.get(old);
    if (known) return known;
    const fresh = newId();
    groupIds.set(old, fresh);
    return fresh;
  };
  db.transaction((tx) => {
    void tx;
    pkg.items.forEach((it, index) => {
      const c = clean[index] as (typeof clean)[number];
      // Only checked columns: ids, ownership and bookkeeping never come from the package.
      const row: Row = { ...c.item.columns };
      row.statusChangedAt ??= now;
      row.productId = mapProduct(row.productId);
      // An item is of its product's category (as in createItem).
      if (row.productId && getProduct(db, target, row.productId as string).category !== row.category) {
        bad(index + 1, 'row.productId');
      }
      for (const k of [
        'deliveredRoadNameId',
        'currentRoadNameId',
        'currentPaintSchemeId',
        'packagingTypeId',
        'locationId',
      ]) {
        if (k in row) row[k] = mapRef(row[k]);
      }
      row.partOfItemId = c.item.partOfItemId ? (itemMap.get(c.item.partOfItemId) ?? null) : null;
      // Set after every item is in (below): the host may come later in the package (L2 review C8).
      if (c.item.mountedOnItemId) mountedOn.set(it.sourceId, c.item.mountedOnItemId);
      row.mountedOnItemId = null;
      if (!pkg.include.paid) {
        row.acquisitionType = pkg.mode === 'give_away' ? 'gift' : 'unknown';
        row.costStatus = pkg.mode === 'give_away' ? 'gift' : 'unknown';
      } else if (pkg.mode === 'give_away') {
        row.acquisitionType = 'gift';
      }
      const created = db
        .insert(items)
        .values({
          ...(row as typeof items.$inferInsert),
          collectionId: target,
          createdBy: ctx.actor.userId ?? null,
          version: 1,
        })
        .returning({ id: items.id })
        .get();
      const id = created.id;
      itemMap.set(it.sourceId, id);
      for (const [key, d] of Object.entries(c.details)) {
        const table = DETAIL_TABLES[key as keyof typeof DETAIL_TABLES];
        if (!table) continue;
        const values: Row = { itemId: id };
        for (const [k, v] of Object.entries(d)) values[k] = k.endsWith('Id') ? mapRef(v) : v;
        db.insert(table)
          .values(values as never)
          .run();
      }
      for (const tagId of it.tagIds) {
        const mapped = mapRef(tagId);
        if (mapped) db.insert(itemTags).values({ itemId: id, tagId: mapped }).onConflictDoNothing().run();
      }
      for (const { values: v, photos } of c.valuations) {
        const vid = db
          .insert(valuations)
          .values({
            ...(v as typeof valuations.$inferInsert),
            collectionId: target,
            itemId: id,
            createdBy: ctx.actor.userId ?? null,
          })
          .returning({ id: valuations.id })
          .get().id;
        linkPhotos(photos, 'valuationId', vid);
      }
      for (const { values: m, photos } of c.modifications) {
        const changes = (m.changes as { field: string; before: unknown; after: unknown }[]).map((ch) => ({
          ...ch,
          before: mapAny(ch.before),
          after: mapAny(ch.after),
        }));
        const mid = db
          .insert(modifications)
          .values({
            ...(m as typeof modifications.$inferInsert),
            performedByMemberId: null,
            sourceOrderLineId: null,
            changes,
            collectionId: target,
            itemId: id,
            createdBy: ctx.actor.userId ?? null,
          })
          .returning({ id: modifications.id })
          .get().id;
        linkPhotos(photos, 'modificationId', mid);
      }
      for (const e of c.events) {
        db.insert(itemEvents)
          .values({
            ...(e as typeof itemEvents.$inferInsert),
            actorUserId: null,
            collectionId: target,
            itemId: id,
          })
          .run();
      }
      db.insert(itemEvents)
        .values({
          collectionId: target,
          itemId: id,
          kind: 'status',
          fromStatus: null,
          toStatus: row.status as never,
          occurredAt: now,
          reason: fromText,
          actorUserId: ctx.actor.userId ?? null,
        })
        .run();
      if (c.movements.length > 0) {
        // Whole packs at the end, for this collection's product (its pack size may differ).
        const ppp = row.productId ? getProduct(db, target, row.productId as string).piecesPerPack : 1;
        checkWholePacks(c.movements, index + 1, ppp);
      }
      for (const { groupSize, ...m } of c.movements) {
        if (m.groupId) {
          const g = newGroupId(m.groupId);
          const said = groupSizes.has(g) ? groupSizes.get(g) : groupSize;
          groupSizes.set(g, said === groupSize ? groupSize : null);
        }
        db.insert(trackMovements)
          .values({
            ...(m as typeof trackMovements.$inferInsert),
            orderLineId: null,
            collectionId: target,
            itemId: id,
            // An opened variety pack links its entries by group: keep that link, under a new id,
            // so the pieces' share of its cost comes along (Codex review of 5be90c8).
            groupId: m.groupId ? newGroupId(m.groupId as string) : null,
            createdBy: ctx.actor.userId ?? null,
          })
          .run();
      }
      // The set's track was counted on the other collection's Track page, not this one's: it's
      // added here below, once every item is in (pre-beta review 7b).
      if (c.setTrack.length > 0 && row.status === 'owned') setsToSend.push(id);
      for (const s of c.setTrack) {
        const productId = mapProduct(s.productId);
        if (productId) {
          db.insert(setTrackLines)
            .values({
              pieces: s.pieces,
              addedOn: null,
              collectionId: target,
              packItemId: id,
              productId,
            })
            .run();
        }
      }
      linkPhotos(it.photos, 'itemId', id);
      writeAudit(db, {
        collectionId: target,
        actor: ctx.actor,
        action: 'create',
        targetType: 'items',
        targetId: id,
        changes: { status: [null, row.status], transferred: [null, fromText] },
      });
    });
    for (const [mounted, host] of mountedOn) {
      const mountedId = itemMap.get(mounted);
      const hostId = itemMap.get(host);
      if (mountedId && hostId) db.update(items).set({ mountedOnItemId: hostId }).where(eq(items.id, mountedId)).run();
    }
    const d = new Date(now);
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    for (const setId of setsToSend) sendSetTrack(db, ctx, setId, today);
    for (const g of groupIds.values()) keepPackGroupIfWhole(db, g, groupSizes.get(g) ?? null);
  });
  const itemIds = [...itemMap.values()];
  reindexItems(db, itemIds);
  return { itemIds, createdReferences, createdProducts };
}

// --- The whole move, on one install ------------------------------------------------------

/** What stops these items leaving with `mode` (empty = fine). */
export function transferProblems(db: Db, collectionId: string, itemIds: string[], mode: TransferMode): string[] {
  let all: string[];
  try {
    all = expandSelection(db, collectionId, itemIds);
  } catch (e) {
    // "Part of a set" and similar are problems to show, not errors.
    if (e instanceof CoreError && e.code === 'validation_failed') return [e.message];
    throw e;
  }
  const problems: string[] = [];
  const rows = db
    .select({ id: items.id, status: items.status, name: items.name, partOf: items.partOfItemId })
    .from(items)
    .where(inArray(items.id, all))
    .all();
  const productName = (id: string) => {
    const productId = getItem(db, collectionId, id).productId;
    return productId
      ? db.select({ name: products.name }).from(products).where(eq(products.id, productId)).get()?.name
      : null;
  };
  const label = (id: string) => rows.find((x) => x.id === id)?.name ?? productName(id) ?? T('transfer.anItem');
  if (mode === 'give_away') {
    for (const r of rows) {
      if (!r.partOf && r.status !== 'owned') problems.push(T('transfer.notOwned', { item: label(r.id) }));
    }
  }
  if (mode === 'move') {
    const onOrders = db
      .select({ itemId: orderLines.itemId, number: orders.orderNumber, direction: orders.direction })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(and(inArray(orderLines.itemId, all), isNull(orders.deletedAt)))
      .all();
    for (const o of onOrders) {
      const item = label(o.itemId as string);
      problems.push(
        o.direction === 'sale'
          ? T('transfer.onSale', { item })
          : o.number
            ? T('transfer.onOrderNumber', { item, number: o.number })
            : T('transfer.onOrder', { item }),
      );
    }
  }
  return problems;
}

/**
 * Moves or gives away items from `ctx.collectionId` to `targetCollectionId` on this install,
 * in one transaction. `targetCtx` acts in the target (the caller has checked the person may
 * edit both collections).
 */
export function transferItems(
  db: Db,
  ctx: Context,
  targetCtx: Context,
  itemIds: string[],
  opts: { mode: 'move' | 'give_away'; include: TransferInclude },
): TransferResult {
  if (targetCtx.collectionId === ctx.collectionId) {
    throw new CoreError('validation_failed', msg('transfer.pickDifferentCollectionMove'));
  }
  const problems = transferProblems(db, ctx.collectionId, itemIds, opts.mode);
  if (problems.length) throw new CoreError('validation_failed', problems[0] as string, { problems });
  const target = db
    .select({ name: collections.name })
    .from(collections)
    .where(eq(collections.id, targetCtx.collectionId))
    .get();
  if (!target) throw new CoreError('not_found', msg('transfer.suchCollection'));
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const pkg = buildTransferPackage(t, ctx.collectionId, itemIds, opts);
    const result = applyTransferPackage(t, targetCtx, pkg);
    const tops = pkg.items.filter((i) => !i.row.partOfItemId).map((i) => i.sourceId);
    // Loads left behind stop riding on a car that has moved away (§13 2026-12-11).
    if (opts.mode === 'move')
      unlinkLoads(
        t,
        ctx,
        pkg.items.map((i) => i.sourceId),
      );
    if (opts.mode === 'move') for (const id of tops) deleteItem(t, ctx, id);
    else markGivenAway(t, ctx, tops, target.name);
    return result;
  });
}

/** The loads riding on the picked items (not picked themselves) at one moment (§13 2026-12-11). */
export interface LoadSnapshot {
  picked: string[];
  loads: string[];
}

export function loadSnapshot(db: Db, collectionId: string, picked: string[]): LoadSnapshot {
  return { picked, loads: loadIdsLeftBehind(db, collectionId, picked) };
}

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

function sameLoads(db: Db, collectionId: string, snap: LoadSnapshot): boolean {
  return sameIds(loadSnapshot(db, collectionId, snap.picked).loads, snap.loads);
}

/**
 * What a move or give-away sends: the picked items, plus the loads riding on them with
 * `withLoads`. `loadsChanged` when `loadIds` (the loads the dialog showed) aren't the loads
 * riding on them now: one put on a car since would go, or be let go, unseen (§13 2026-12-11).
 */
export function transferSelection(
  db: Db,
  collectionId: string,
  picked: string[],
  opts: { withLoads?: boolean; loadIds?: string[] | undefined },
): { itemIds: string[]; loadsChanged: boolean; snapshot: LoadSnapshot } {
  // One lookup: what's sent, the comparison and the snapshot a give-away checks later.
  const snapshot = loadSnapshot(db, collectionId, picked);
  const loadsChanged = opts.loadIds !== undefined && !sameIds(snapshot.loads, opts.loadIds);
  return { itemIds: opts.withLoads ? [...picked, ...snapshot.loads] : picked, loadsChanged, snapshot };
}

/** True when `err` is markGivenAway refusing because the loads changed since its snapshot. */
export const isLoadsChanged = (err: unknown): boolean =>
  err instanceof CoreError && err.messageKey === 'transfer.loadsChanged';

/** Marks items (top-level ones; sets take their items) as Given away to `toName`. */
export function markGivenAway(
  db: Db,
  ctx: Context,
  itemIds: string[],
  toName: string,
  /** The give-away file request (a UUID): recorded with the status changes, in one transaction. */
  requestId?: string,
  /**
   * The loads riding on the items when the give-away was made (its file): checked first, in the
   * same transaction, and refused (version_conflict, isLoadsChanged) if they're not the same now.
   */
  snapshot?: LoadSnapshot,
): void {
  const today = new Date().toISOString().slice(0, 10);
  db.transaction((tx) => {
    const t = tx as unknown as Db;
    if (snapshot && !sameLoads(t, ctx.collectionId, snapshot)) {
      throw new CoreError('version_conflict', msg('transfer.loadsChanged'));
    }
    if (requestId) {
      writeAudit(t, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'give_away',
        targetId: requestId,
        changes: { givenAway: [null, itemIds] },
        requestId,
      });
    }
    // Loads going too are given away first, so they keep riding on their car; a car then lets
    // go of the loads that stay (§13 2026-12-11). A car inside a set that goes counts as going:
    // callers pass only top-level ids (Antigravity review C1).
    const going = new Set([
      ...itemIds,
      ...(itemIds.length
        ? t
            .select({ id: items.id })
            .from(items)
            .where(
              and(
                eq(items.collectionId, ctx.collectionId),
                inArray(items.partOfItemId, itemIds),
                isNull(items.deletedAt),
              ),
            )
            .all()
            .map((r) => r.id)
        : []),
    ]);
    const ridesOnGiven = (id: string) => {
      const on = getItem(t, ctx.collectionId, id).mountedOnItemId;
      return on !== null && going.has(on);
    };
    const ordered = [...itemIds.filter(ridesOnGiven), ...itemIds.filter((id) => !ridesOnGiven(id))];
    for (const id of ordered) {
      const item = getItem(t, ctx.collectionId, id);
      if (item.partOfItemId && itemIds.includes(item.partOfItemId)) continue;
      changeItemStatus(t, ctx, id, {
        to: 'given_away',
        version: item.version,
        effectiveOn: today,
        reason: T('transfer.givenTo', { name: toName }),
        cascade: true,
        loads: 'stay',
      });
      // The set's track goes with it: the receiver adds it to their Track page (Codex adversarial
      // review of item 7). Undoing the give-away puts it back (undoStatusChange).
      if (item.role === 'pack' && item.status === 'owned') {
        takeBackSetTrack(t, ctx, id, today, T('transfer.givenTo', { name: toName }));
      }
    }
  });
}

/**
 * Whether a give-away file request has already marked its items (markGivenAway with that id).
 * A retry of the request reads this, so it never gives away again an item put back to Owned
 * since (plain Codex review of 7b91991).
 */
export function giveAwayRecorded(db: Db, collectionId: string, requestId: string): boolean {
  return !!db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.collectionId, collectionId),
        eq(auditLog.targetType, 'give_away'),
        eq(auditLog.targetId, requestId),
      ),
    )
    .get();
}
