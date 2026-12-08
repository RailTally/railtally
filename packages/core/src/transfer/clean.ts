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
  DETAILS_FOR_CATEGORY,
  ElectronicsInput,
  EquipmentInput,
  LocomotiveInput,
  StructureInput,
} from '../items/schemas.ts';
import { itemColumns } from '../items/service.ts';
import { CreateValuation } from '../items/valuations.ts';
import { msg } from '../messages.ts';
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
function bad(n: number, part: string): never {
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
  return { columns: { ...itemColumns(input), ...rest }, partOfItemId, mountedOnItemId };
}

const DETAIL_SCHEMAS = {
  equipment: EquipmentInput,
  locomotive: LocomotiveInput,
  structure: StructureInput,
  electronics: ElectronicsInput,
} as const;

/** The item's detail records, only those its category has, each checked like the item form's. */
export function cleanDetails(category: string, details: Record<string, Row>, n: number): Record<string, Row> {
  const allowed = DETAILS_FOR_CATEGORY[category as keyof typeof DETAILS_FOR_CATEGORY] ?? [];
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

/** A status / expected-date history row → columns. */
export function cleanEvent(row: Row, n: number, i: number): Row {
  const picked = Object.fromEntries(EVENT_KEYS.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));
  return check(Event, picked, n, `events.${i}`);
}

const Movement = z
  .strictObject({
    occurredOn: isoDate,
    fromBucket: z.enum(TRACK_BUCKETS).nullable(),
    toBucket: z.enum(TRACK_BUCKETS).nullable(),
    fromFlag: z.enum(TRACK_FLAGS).default('none'),
    toFlag: z.enum(TRACK_FLAGS).default('none'),
    pieces: z.number().int().positive().max(1_000_000),
    reason: z.enum(MOVEMENT_REASONS),
    fromSet: z.boolean().default(false),
    note: text(1000).nullable().default(null),
  })
  .refine((m) => m.fromBucket !== null || m.toBucket !== null, { path: ['toBucket'], message: 'from or to' });

/**
 * A track lot's movements → columns, checked like `recordTrackMovement`; taken in order, no
 * place may ever hold fewer than zero pieces.
 */
export function cleanMovements(rows: Row[], n: number): Row[] {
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
      },
      n,
      `movements.${i}`,
    ),
  );
  const balance = new Map<string, number>();
  for (const m of out) {
    if (m.toBucket)
      balance.set(`${m.toBucket}|${m.toFlag}`, (balance.get(`${m.toBucket}|${m.toFlag}`) ?? 0) + m.pieces);
    if (m.fromBucket) {
      const k = `${m.fromBucket}|${m.fromFlag}`;
      const left = (balance.get(k) ?? 0) - m.pieces;
      if (left < 0) throw new CoreError('validation_failed', msg('transfer.trackGoesBelowZero', { n }));
      balance.set(k, left);
    }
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

/** A product's contents row (a set product's parts). */
export const ProductContent = z.object({
  childProductId: id,
  quantity: z.number().int().positive().max(100_000),
  position: z.number().int().min(0).max(100_000),
});

/** A photo or document link's own fields. */
export const LinkFields = {
  tag: z.enum(ATTACHMENT_TAGS),
  caption: text(500).nullable(),
  sortOrder: z.number().int().min(-1_000_000).max(1_000_000),
};
