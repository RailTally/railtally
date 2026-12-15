// Checks the rows of a transfer package with the same rules as a normal create (Codex review
// 2026-12-08, #13), before anything is written. A file can be hand-edited, so its rows are never
// inserted as they are: each one is rebuilt from the fields the create schemas accept, and derived
// columns (`*_norm`) are worked out here instead of taken from the file. Anything that doesn't
// pass stops the whole import, naming the item and the field.

import {
  ATTACHMENT_TAGS,
  DATE_PRECISIONS,
  ITEM_EVENT_KINDS,
  ITEM_ROLES,
  ITEM_STATUSES,
  MOVEMENT_REASONS,
  TRACK_BUCKETS,
  TRACK_FLAGS,
} from '@railtally/shared';
import { z } from 'zod';
import { id } from '../common.ts';
import { CoreError } from '../errors.ts';
import { ModificationFields } from '../items/modifications.ts';
import {
  CreateItem,
  type CreateItemInput,
  DETAILS_FOR_CATEGORY,
  ElectronicsInput,
  EquipmentInput,
  LOT_COPY_FIELDS,
  LocomotiveInput,
  StructureInput,
} from '../items/schemas.ts';
import { itemColumns } from '../items/service.ts';
import { CreateValuation } from '../items/valuations.ts';
import { msg } from '../messages.ts';
import { normalizeCatalogNumber } from '../normalize.ts';
import { ContentsInput, CreateProduct, IdentifierInput } from '../products/service.ts';
import { checkMovementRules } from '../track/service.ts';
import { isoDate, text } from '../validation.ts';

type Row = Record<string, unknown>;

/** Where a bad value sits: item `n` (1-based) of the file, and the field's path within it. */
function check<S extends z.ZodType>(schema: S, value: unknown, n: number, path: string): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const part = [path, ...(issue?.path ?? []).map(String)].filter(Boolean).join('.');
  throw new CoreError('validation_failed', msg('transfer.badItemInFile', { n, part }), {
    fields: { [part]: [issue?.message ?? 'invalid'] },
  });
}

/** Refuses the file: item `n`, field `part`. */
export function bad(n: number, part: string): never {
  throw new CoreError('validation_failed', msg('transfer.badItemInFile', { n, part }), {
    fields: { [part]: ['invalid'] },
  });
}

const date = (on: unknown, precision: unknown) => (on == null && precision == null ? null : { on, precision });
const amount = (amountMinor: unknown, currency: unknown) =>
  amountMinor == null && currency == null ? null : { amountMinor, currency };
/** Undefined stays undefined (the field is left out); anything else, null included, is checked. */
const opt = (v: unknown) => (v === undefined ? undefined : v);

// Item columns that aren't in the create schema (set by core on purpose, e.g. sets and packs).
const ItemExtras = z.object({
  role: z.enum(ITEM_ROLES).default('normal'),
  costWeight: z.number().int().min(0).max(1_000_000).default(1),
  isWeathered: z.boolean().default(false),
  statusChangedAt: z.number().int().min(0).max(8_640_000_000_000_000).optional(),
  partOfItemId: id.nullable().default(null),
  mountedOnItemId: id.nullable().default(null),
});

export interface CleanItem {
  /** Item columns, `*_norm` included; links still hold the file's ids. */
  columns: Row;
  partOfItemId: string | null;
  mountedOnItemId: string | null;
}

/**
 * Counted track from a file made before §13 2026-12-11 "Counted track": the same clean-up as
 * migration 0031. Its copy details go; a price paid stays with its date (the date its
 * exchange rate is looked up on).
 */
function asListing(input: CreateItemInput): CreateItemInput {
  const out: CreateItemInput = { ...input, forSale: false, askingPrice: null, saleNote: null };
  for (const f of LOT_COPY_FIELDS) {
    if (f === 'pricePaid' || (f === 'acquired' && input.pricePaid)) continue;
    out[f] = null;
  }
  return out;
}

/** An item row from a file → columns, checked like `createItem` would check them. */
export function cleanItemRow(row: Row, n: number): CleanItem {
  const input = check(
    CreateItem,
    {
      category: row.category,
      productId: opt(row.productId),
      name: opt(row.name),
      trackingMode: opt(row.trackingMode),
      draftSource: opt(row.draftSource),
      eta: date(row.etaOn, row.etaPrecision),
      wishlistMaxPrice: amount(row.wishlistMaxPriceMinor, row.wishlistCurrency),
      wishlistPriority: opt(row.wishlistPriority),
      deliveredRoadNameId: opt(row.deliveredRoadNameId),
      deliveredRoadNumber: opt(row.deliveredRoadNumber),
      deliveredReportingMark: opt(row.deliveredReportingMark),
      currentRoadNameId: opt(row.currentRoadNameId),
      currentRoadNumber: opt(row.currentRoadNumber),
      currentReportingMark: opt(row.currentReportingMark),
      currentPaintSchemeId: opt(row.currentPaintSchemeId),
      conditionGrade: opt(row.conditionGrade),
      conditionNote: opt(row.conditionNote),
      packagingTypeId: opt(row.packagingTypeId),
      boxConditionGrade: opt(row.boxConditionGrade),
      locationId: opt(row.locationId),
      serialNumber: opt(row.serialNumber),
      boxBarcode: opt(row.boxBarcode),
      acquisitionType: opt(row.acquisitionType),
      acquired: date(row.acquiredOn, row.acquiredPrecision),
      costStatus: opt(row.costStatus),
      estimatedCost: amount(row.estimatedCostMinor, row.estimatedCostCurrency),
      pricePaid: amount(row.pricePaidMinor, row.pricePaidCurrency),
      forSale: opt(row.forSale),
      askingPrice: amount(row.askingPriceMinor, row.askingCurrency),
      saleNote: opt(row.saleNote),
      notes: opt(row.notes),
      customFields: opt(row.customFields),
      status: row.status,
    },
    n,
    'row',
  );
  if (!input.category) bad(n, 'row.category');
  if (!input.status) bad(n, 'row.status');
  // Same rule as createItem (and the table's CHECK): only a draft has a draft source.
  if ((input.status === 'draft') !== (input.draftSource != null)) bad(n, 'row.draftSource');
  // Same rule as createItem: counted track is never preordered (§13 2026-12-11), also in an older file.
  if (input.trackingMode === 'lot' && input.status === 'preordered') bad(n, 'row.status');
  const extras = check(
    ItemExtras,
    {
      role: opt(row.role),
      costWeight: opt(row.costWeight),
      isWeathered: opt(row.isWeathered),
      statusChangedAt: opt(row.statusChangedAt),
      partOfItemId: opt(row.partOfItemId),
      mountedOnItemId: opt(row.mountedOnItemId),
    },
    n,
    'row',
  );
  if (extras.role === 'pack' && input.trackingMode === 'lot') bad(n, 'row.trackingMode');
  const { partOfItemId, mountedOnItemId, ...rest } = extras;
  const cleaned = input.trackingMode === 'lot' ? asListing(input) : input;
  return { columns: { ...itemColumns(cleaned), ...rest }, partOfItemId, mountedOnItemId };
}

const DETAIL_SCHEMAS = {
  equipment: EquipmentInput,
  locomotive: LocomotiveInput,
  structure: StructureInput,
  electronics: ElectronicsInput,
} as const;

/** The item's detail records, only those its category has, each checked like the item form's. */
export function cleanDetails(
  category: string,
  role: unknown,
  details: Record<string, Row>,
  n: number,
): Record<string, Row> {
  // A set (pack) holds other items and has no details of its own (as in createItem).
  const allowed = role === 'pack' ? [] : (DETAILS_FOR_CATEGORY[category as keyof typeof DETAILS_FOR_CATEGORY] ?? []);
  const out: Record<string, Row> = {};
  for (const [key, d] of Object.entries(details)) {
    if (!(allowed as string[]).includes(key)) bad(n, `details.${key}`);
    const { itemId: _ignored, ...values } = d;
    out[key] = check(DETAIL_SCHEMAS[key as keyof typeof DETAIL_SCHEMAS], values, n, `details.${key}`) as Row;
  }
  return out;
}

const VALUATION_KEYS = Object.keys(CreateValuation.shape);
const Valuation = CreateValuation.required({ currency: true });

/** A valuation row → columns, checked like `addValuation`. */
export function cleanValuation(row: Row, n: number, i: number): Row {
  const picked = Object.fromEntries(VALUATION_KEYS.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));
  return check(Valuation, picked, n, `valuations.${i}`);
}

const Modification = z
  .strictObject({
    ...ModificationFields,
    changes: z
      .array(z.strictObject({ field: z.string().min(1).max(100), before: z.unknown(), after: z.unknown() }))
      .max(200),
    groupId: id.nullable(),
  })
  .omit({ performedByMemberId: true })
  .partial()
  .required({ kind: true });

/** A modification row → columns, checked like `addModification` (who did it: the name only). */
export function cleanModification(row: Row, n: number, i: number): Row {
  const m = check(
    Modification,
    {
      kind: row.kind,
      performed: date(row.performedOn, row.performedPrecision),
      performedBy: opt(row.performedBy),
      performedByName: opt(row.performedByName),
      description: opt(row.description),
      cost: amount(row.costMinor, row.costCurrency),
      changes: opt(row.changes),
      groupId: opt(row.groupId),
    },
    n,
    `modifications.${i}`,
  );
  return {
    kind: m.kind,
    performedOn: m.performed?.on ?? null,
    performedPrecision: m.performed?.precision ?? null,
    ...(m.performedBy !== undefined && { performedBy: m.performedBy }),
    performedByName: m.performedByName ?? null,
    description: m.description ?? null,
    costMinor: m.cost?.amountMinor ?? null,
    costCurrency: m.cost?.currency ?? null,
    changes: m.changes ?? [],
    groupId: m.groupId ?? null,
  };
}

const Event = z.strictObject({
  kind: z.enum(ITEM_EVENT_KINDS),
  fromStatus: z.enum(ITEM_STATUSES).nullable().optional(),
  toStatus: z.enum(ITEM_STATUSES).nullable().optional(),
  fromEtaOn: isoDate.nullable().optional(),
  toEtaOn: isoDate.nullable().optional(),
  etaPrecision: z.enum(DATE_PRECISIONS).nullable().optional(),
  occurredAt: z.number().int().min(0).max(8_640_000_000_000_000),
  effectiveOn: isoDate.nullable().optional(),
  reason: text(500).nullable().optional(),
});
const EVENT_KEYS = Object.keys(Event.shape);
// Same rule as the table: a status change says what it changed to.
const CheckedEvent = Event.refine((e) => e.kind !== 'status' || e.toStatus != null, {
  path: ['toStatus'],
  message: 'a status change needs the new status',
});

/** A status / expected-date history row → columns. */
export function cleanEvent(row: Row, n: number, i: number): Row {
  const picked = Object.fromEntries(EVENT_KEYS.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));
  return check(CheckedEvent, picked, n, `events.${i}`);
}

// Pieces as stored: typed directly (up to 1,000,000) or as packs (up to 100,000 packs of up to
// 10,000 pieces each).
const MAX_STORED_PIECES = 1_000_000_000;

const Movement = z.strictObject({
  occurredOn: isoDate,
  fromBucket: z.enum(TRACK_BUCKETS).nullable(),
  toBucket: z.enum(TRACK_BUCKETS).nullable(),
  fromFlag: z.enum(TRACK_FLAGS).default('none'),
  toFlag: z.enum(TRACK_FLAGS).default('none'),
  pieces: z.number().int().positive().max(MAX_STORED_PIECES),
  reason: z.enum(MOVEMENT_REASONS),
  fromSet: z.boolean().default(false),
  note: text(1000).nullable().default(null),
  /** Links the entries of one opened variety pack (its cost is split over them). */
  groupId: id.nullable().default(null),
  /** How many entries that group had in the collection it came from. */
  groupSize: z.number().int().positive().max(10_000).nullable().default(null),
});
type CleanMovement = z.output<typeof Movement>;

/** The track service's own rules for each movement, those that don't depend on the pack size. */
function checkFileMovements(movements: CleanMovement[], n: number): void {
  movements.forEach((m, i) => {
    try {
      checkMovementRules(
        {
          from: m.fromBucket ? { bucket: m.fromBucket, flag: m.fromFlag } : null,
          to: m.toBucket ? { bucket: m.toBucket, flag: m.toFlag } : null,
          pieces: m.pieces,
          reason: m.reason,
        },
        1,
      );
    } catch (e) {
      if (e instanceof CoreError) bad(n, `movements.${i}`);
      throw e;
    }
  });
}

/** Pieces in each place at the end. */
function endCounts(movements: CleanMovement[]): Map<string, number> {
  const balance = new Map<string, number>();
  for (const m of movements) {
    if (m.toBucket)
      balance.set(`${m.toBucket}|${m.toFlag}`, (balance.get(`${m.toBucket}|${m.toFlag}`) ?? 0) + m.pieces);
    if (m.fromBucket) {
      balance.set(`${m.fromBucket}|${m.fromFlag}`, (balance.get(`${m.fromBucket}|${m.fromFlag}`) ?? 0) - m.pieces);
    }
  }
  return balance;
}

/**
 * Sealed and used packs must end as whole packs of this collection's product (`ppp` pieces).
 * Only the end counts: a product's pack size can be corrected after pieces were recorded.
 */
export function checkWholePacks(movements: CleanMovement[], n: number, ppp: number): void {
  for (const [place, pieces] of endCounts(movements)) {
    const bucket = place.split('|')[0];
    if ((bucket === 'sealed' || bucket === 'used_pack') && pieces % ppp !== 0) bad(n, 'movements');
  }
}

/**
 * A track lot's movements → columns, checked like `recordTrackMovement`. Every place must end up
 * holding zero or more pieces. Only the end counts: the service allows a backdated removal against
 * stock already there, and files from before 2026-12-08 don't list movements in recording order.
 */
export function cleanMovements(rows: Row[], n: number): CleanMovement[] {
  const out = rows.map((r, i) =>
    check(
      Movement,
      {
        occurredOn: r.occurredOn,
        fromBucket: r.fromBucket ?? null,
        toBucket: r.toBucket ?? null,
        fromFlag: opt(r.fromFlag),
        toFlag: opt(r.toFlag),
        pieces: r.pieces,
        reason: r.reason,
        fromSet: opt(r.fromSet),
        note: opt(r.note),
        groupId: opt(r.groupId),
        groupSize: opt(r.groupSize),
      },
      n,
      `movements.${i}`,
    ),
  );
  checkFileMovements(out, n);
  if ([...endCounts(out).values()].some((v) => v < 0)) {
    throw new CoreError('validation_failed', msg('transfer.trackGoesBelowZero', { n }));
  }
  return out;
}

const SetTrack = z.strictObject({
  productId: id,
  pieces: z.number().int().positive().max(1_000_000),
  addedOn: isoDate.nullable().default(null),
});

/** A set's track line → columns (product still the file's id). */
export function cleanSetTrack(row: Row, n: number, i: number): z.output<typeof SetTrack> {
  return check(
    SetTrack,
    { productId: row.productId, pieces: row.pieces, addedOn: opt(row.addedOn) },
    n,
    `setTrack.${i}`,
  );
}

/** A photo or document link's own fields. */
export const LinkFields = {
  tag: z.enum(ATTACHMENT_TAGS),
  caption: text(500).nullable(),
  sortOrder: z.number().int().min(-1_000_000).max(1_000_000),
};

/** Refuses the file: catalog entry `part` (its key in the file, and the field). */
function badProduct(part: string, message = 'invalid'): never {
  throw new CoreError('validation_failed', msg('transfer.badProductInFile', { part }), {
    fields: { [part]: [message] },
  });
}

function checkProduct<S extends z.ZodType>(schema: S, value: unknown, path: string): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  return badProduct([path, ...(issue?.path ?? []).map(String)].join('.'), issue?.message);
}

export interface CleanProduct {
  /** `createProduct` input; links still hold the file's ids. */
  input: z.output<typeof CreateProduct>;
  /** Worked out from the catalog number, never taken from the file. */
  catalogNorm: string | null;
  identifiers: z.output<typeof IdentifierInput>[];
  contents: z.output<typeof ContentsInput>;
}

/** A catalog entry from a file, checked like `createProduct` (and its barcodes and contents). */
export function cleanProduct(srcId: string, p: Row): CleanProduct {
  const input = checkProduct(
    CreateProduct,
    {
      category: p.category,
      name: p.name,
      manufacturerId: opt(p.manufacturerId),
      productLineId: opt(p.productLineId),
      catalogNumber: opt(p.catalogNumberRaw),
      scaleId: opt(p.scaleId),
      description: opt(p.description),
      prototypeModelId: opt(p.prototypeModelId),
      carTypeId: opt(p.carTypeId),
      trackSystemId: opt(p.trackSystemId),
      factoryRoadNameId: opt(p.factoryRoadNameId),
      factoryRoadNumber: opt(p.factoryRoadNumber),
      factoryReportingMark: opt(p.factoryReportingMark),
      factoryPaintSchemeId: opt(p.factoryPaintSchemeId),
      releaseLabel: opt(p.releaseLabel),
      release: date(p.releaseOn, p.releasePrecision),
      msrp: amount(p.msrpMinor, p.msrpCurrency),
      piecesPerPack: opt(p.piecesPerPack),
      isKit: opt(p.isKit),
      soldOnlyInSet: opt(p.soldOnlyInSet),
      attributes: opt(p.attributes),
    },
    `products.${srcId}`,
  );
  const identifiers = ((p.identifiers as Row[]) ?? []).map((ident, i) =>
    checkProduct(
      IdentifierInput,
      { kind: ident.kind, value: ident.value, retailerId: opt(ident.retailerId) },
      `products.${srcId}.identifiers.${i}`,
    ),
  );
  const contents = checkProduct(
    ContentsInput,
    // In their saved order (the setter numbers them by array order).
    ((p.contents as Row[]) ?? [])
      .map((c, i) => ({ c, at: typeof c.position === 'number' ? c.position : i }))
      .sort((a, b) => a.at - b.at)
      .map(({ c }) => ({ childProductId: c.childProductId, quantity: c.quantity })),
    `products.${srcId}.contents`,
  );
  return {
    input,
    catalogNorm: normalizeCatalogNumber(typeof input.catalogNumber === 'string' ? input.catalogNumber : null),
    identifiers,
    contents,
  };
}
