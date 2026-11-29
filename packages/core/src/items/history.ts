// Per-item change history (parking lot, built 2026-11-27): one readable timeline from what
// is already recorded. Nothing new is stored; every write path already logs to `audit_log`
// in the same transaction, and status / expected-date changes are in `item_events`.
//
//  - Status and expected-date changes come from `item_events` (they carry the "when" and
//    the note); the same keys are left out of the audit entries so nothing shows twice.
//  - "Added" comes from the item's create entry, or "Imported from <file>, row N" when an
//    import made it. Spreadsheet updates are marked as such.
//  - Edits list each changed field with names instead of ids ("Location: Shelf A → Shelf B").
//  - Photos/files, values and Claude's suggested dates are included; modifications are not
//    (the item page shows them from their own table, with their own wording).

import type { Db } from '@railtally/db';
import {
  apiTokens,
  attachments,
  auditLog,
  collections,
  etaSuggestions,
  importBatches,
  importBatchRows,
  itemEvents,
  items,
  locations,
  members,
  products,
  referenceValues,
  roadNames,
  users,
  valuations,
} from '@railtally/db/schema';
import { ATTACHMENT_TAGS } from '@railtally/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { scaleLengthUnit, weightUnit } from '../units.ts';
import { etaLabel } from './eta.ts';

export interface HistoryEntry {
  id: string;
  /** Epoch ms. */
  at: number;
  /** "Sam", `Sam (API token "Claude")`, "Import", or null when not known. */
  who: string | null;
  kind: 'added' | 'edited' | 'status' | 'eta' | 'trashed' | 'restored' | 'files' | 'value' | 'suggestion';
  title: string;
  lines: string[];
}

const STATUS: Record<string, string> = {
  draft: 'Draft',
  wishlist: 'Wishlist',
  preordered: 'Preordered',
  owned: 'Owned',
  sold: 'Sold',
  traded: 'Traded',
  given_away: 'Given away',
  lost: 'Lost',
  disposed: 'Disposed',
};

const VALUE_KINDS: Record<string, string> = {
  replacement: 'Replacement value',
  actual_cash: 'Actual cash value',
  market: 'Market value',
  appraisal: 'Appraisal',
};

/** Readable names for item and detail fields. Fields not listed here are not shown. */
const FIELDS: Record<string, string> = {
  productId: 'Product',
  name: 'Name',
  partOfItemId: 'Part of',
  mountedOnItemId: 'Mounted on',
  costWeight: 'Share of the pack price',
  wishlistMaxPriceMinor: 'Most you will pay',
  wishlistPriority: 'Wishlist priority',
  deliveredRoadNameId: 'Road name (as delivered)',
  deliveredRoadNumber: 'Road number (as delivered)',
  deliveredReportingMark: 'Reporting mark (as delivered)',
  currentRoadNameId: 'Road name',
  currentRoadNumber: 'Road number',
  currentReportingMark: 'Reporting mark',
  currentPaintSchemeId: 'Paint scheme',
  isWeathered: 'Weathered',
  conditionGrade: 'Condition',
  conditionNote: 'Condition note',
  packagingTypeId: 'Packaging',
  boxConditionGrade: 'Box condition',
  locationId: 'Location',
  ownerMemberId: 'Owner',
  serialNumber: 'Serial number',
  boxBarcode: 'Box barcode',
  acquisitionType: 'How it was acquired',
  acquiredOn: 'Date bought',
  costStatus: 'Cost',
  pricePaidMinor: 'Price paid',
  estimatedCostMinor: 'Estimated cost',
  forSale: 'For sale',
  askingPriceMinor: 'Asking price',
  notes: 'Notes',
  tagIds: 'Tags',
  'equipment.carTypeId': 'Car type',
  'equipment.prototypeModelId': 'Prototype',
  'equipment.lengthScaleFt': 'Length',
  'equipment.weightG': 'Weight',
  'equipment.color': 'Color',
  'equipment.builtLabel': 'Built date',
  'equipment.capacity': 'Capacity',
  'equipment.capacityUnit': 'Capacity unit',
  'equipment.axleCount': 'Axles',
  'equipment.couplerTypeId': 'Couplers',
  'equipment.couplersConverted': 'Couplers converted',
  'equipment.couplerHeightChecked': 'Coupler height checked',
  'equipment.wheelTypeId': 'Wheels',
  'equipment.wheelDiameterIn': 'Wheel diameter (in)',
  'equipment.axleLengthId': 'Axle length',
  'equipment.resistorWheels': 'Resistor wheels',
  'equipment.minRadiusMm': 'Minimum radius (mm)',
  'locomotive.dccStatus': 'DCC',
  'locomotive.decoderModelId': 'Decoder',
  'locomotive.decoderInstall': 'Decoder install',
  'locomotive.shortAddress': 'Short address',
  'locomotive.longAddress': 'Long address',
  'locomotive.consistAddress': 'Consist address',
  'locomotive.lighting': 'Lighting',
  'locomotive.functionLabels': 'Function labels',
  'locomotive.driveNote': 'Drive note',
  'structure.buildState': 'Build state',
  'structure.construction': 'Construction',
  'structure.partsComplete': 'Parts complete',
  'structure.footprintWMm': 'Footprint width (mm)',
  'structure.footprintDMm': 'Footprint depth (mm)',
  'structure.lighted': 'Lighted',
  'electronics.roleId': 'Role',
  'electronics.firmwareVersion': 'Firmware',
  'electronics.firmwareCheckedOn': 'Firmware checked',
  'electronics.hardwareRevision': 'Hardware revision',
  'electronics.warrantyUntilOn': 'Warranty until',
};

/** Money fields and the currency field that goes with each. */
const MONEY: Record<string, string> = {
  wishlistMaxPriceMinor: 'wishlistCurrency',
  pricePaidMinor: 'pricePaidCurrency',
  estimatedCostMinor: 'estimatedCostCurrency',
  askingPriceMinor: 'askingCurrency',
};

/** Shown by item_events instead, or internal. */
const HIDDEN = new Set(['status', 'statusChangedAt', 'etaOn', 'etaPrecision', 'version', 'updatedAt']);

/** Spreadsheet updates write their audit entries in the same transaction as the batch. */
const IMPORT_WINDOW_MS = 60_000;

function money(minor: unknown, currency: unknown): string {
  if (typeof minor !== 'number') return '—';
  const code = typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : 'USD';
  try {
    const f = new Intl.NumberFormat('en-US', { style: 'currency', currency: code });
    return f.format(minor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2));
  } catch {
    return `${minor} ${code}`;
  }
}

function clip(text: string, max = 80): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function itemHistory(db: Db, collectionId: string, itemId: string): HistoryEntry[] {
  // Weights and lengths read in the collection's units, like the rest of the app.
  const system =
    db.select({ u: collections.units }).from(collections).where(eq(collections.id, collectionId)).get()?.u ??
    'imperial';
  const weight = weightUnit(system);
  const length = scaleLengthUnit(system);
  const audits = db
    .select()
    .from(auditLog)
    .where(
      and(eq(auditLog.collectionId, collectionId), eq(auditLog.targetType, 'items'), eq(auditLog.targetId, itemId)),
    )
    .all();
  const valuationRows = db
    .select({ id: valuations.id, currency: valuations.currency })
    .from(valuations)
    .where(and(eq(valuations.collectionId, collectionId), eq(valuations.itemId, itemId)))
    .all();
  const suggestionRows = db
    .select({ id: etaSuggestions.id })
    .from(etaSuggestions)
    .where(and(eq(etaSuggestions.collectionId, collectionId), eq(etaSuggestions.itemId, itemId)))
    .all();
  const related = [
    ...(valuationRows.length
      ? db
          .select()
          .from(auditLog)
          .where(
            and(
              eq(auditLog.collectionId, collectionId),
              eq(auditLog.targetType, 'valuations'),
              inArray(
                auditLog.targetId,
                valuationRows.map((v) => v.id),
              ),
            ),
          )
          .all()
      : []),
    ...(suggestionRows.length
      ? db
          .select()
          .from(auditLog)
          .where(
            and(
              eq(auditLog.collectionId, collectionId),
              eq(auditLog.targetType, 'eta_suggestions'),
              inArray(
                auditLog.targetId,
                suggestionRows.map((s) => s.id),
              ),
            ),
          )
          .all()
      : []),
  ];
  const events = db
    .select()
    .from(itemEvents)
    .where(and(eq(itemEvents.collectionId, collectionId), eq(itemEvents.itemId, itemId)))
    .all();
  const importRows = db
    .select({
      action: importBatchRows.action,
      row: importBatchRows.sourceRow,
      sheet: importBatchRows.sourceSheet,
      file: importBatches.sourceFilename,
      appliedAt: importBatches.appliedAt,
    })
    .from(importBatchRows)
    .innerJoin(importBatches, eq(importBatches.id, importBatchRows.batchId))
    .where(
      and(
        eq(importBatches.collectionId, collectionId),
        eq(importBatchRows.targetType, 'item'),
        eq(importBatchRows.targetId, itemId),
      ),
    )
    .all();

  // ---- Names: people and tokens, then every id that appears in a change.
  const allAudits = [...audits, ...related];
  const userIds = new Set<string>();
  const tokenIds = new Set<string>();
  for (const a of allAudits) {
    if (a.actorUserId) userIds.add(a.actorUserId);
    if (a.actorTokenId) tokenIds.add(a.actorTokenId);
  }
  for (const e of events) if (e.actorUserId) userIds.add(e.actorUserId);
  const userName = new Map(
    userIds.size
      ? db
          .select({ id: users.id, name: users.displayName })
          .from(users)
          .where(inArray(users.id, [...userIds]))
          .all()
          .map((u) => [u.id, u.name])
      : [],
  );
  const tokenName = new Map(
    tokenIds.size
      ? db
          .select({ id: apiTokens.id, name: apiTokens.name })
          .from(apiTokens)
          .where(inArray(apiTokens.id, [...tokenIds]))
          .all()
          .map((t) => [t.id, t.name])
      : [],
  );

  const ids = new Set<string>();
  for (const a of audits) {
    for (const [key, pair] of Object.entries(a.changes)) {
      if (!(key.endsWith('Id') || key === 'tagIds' || key.startsWith('attachment.'))) continue;
      for (const v of pair) {
        if (typeof v === 'string') ids.add(v);
        else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') ids.add(x);
      }
    }
  }
  const names = new Map<string, string>();
  if (ids.size) {
    const list = [...ids];
    const add = (rows: { id: string; name: string | null }[]) => {
      for (const r of rows) if (r.name) names.set(r.id, r.name);
    };
    add(
      db
        .select({ id: referenceValues.id, name: referenceValues.name })
        .from(referenceValues)
        .where(inArray(referenceValues.id, list))
        .all(),
    );
    add(db.select({ id: locations.id, name: locations.name }).from(locations).where(inArray(locations.id, list)).all());
    add(db.select({ id: roadNames.id, name: roadNames.name }).from(roadNames).where(inArray(roadNames.id, list)).all());
    add(db.select({ id: products.id, name: products.name }).from(products).where(inArray(products.id, list)).all());
    add(db.select({ id: members.id, name: members.name }).from(members).where(inArray(members.id, list)).all());
    add(db.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, list)).all());
    add(
      db
        .select({ id: attachments.id, name: attachments.originalFilename })
        .from(attachments)
        .where(inArray(attachments.id, list))
        .all(),
    );
  }

  const who = (kind: string, userId: string | null, tokenId: string | null): string | null => {
    const person = userId ? (userName.get(userId) ?? null) : null;
    if (kind === 'token') {
      const token = tokenId ? tokenName.get(tokenId) : undefined;
      const via = token ? `API token "${token}"` : 'an API token';
      return person ? `${person} (${via})` : via;
    }
    if (kind === 'import') return person ? `${person} (import)` : 'Import';
    if (kind === 'system') return 'RailTally';
    return person;
  };

  const show = (field: string, value: unknown, changes: Record<string, [unknown, unknown]>, side: 0 | 1): string => {
    if (value === null || value === undefined || value === '') return '—';
    if (field in MONEY) return money(value, changes[MONEY[field] as string]?.[side]);
    if (field === 'tagIds' && Array.isArray(value)) {
      return value.length ? value.map((v) => names.get(String(v)) ?? '(removed)').join(', ') : '—';
    }
    if (field.endsWith('Id')) return names.get(String(value)) ?? '(removed)';
    if (typeof value === 'boolean') return value ? 'yes' : 'no';
    if (field === 'equipment.weightG' && typeof value === 'number') return `${weight.toDisplay(value)} ${weight.label}`;
    if (field === 'equipment.lengthScaleFt' && typeof value === 'number')
      return `${length.toDisplay(value)} ${length.label}`;
    if (field === 'costWeight' && typeof value === 'number') return `${Math.round(value * 1000) / 10}%`;
    if (field === 'acquiredOn') {
      const precision = changes.acquiredPrecision?.[side];
      return etaLabel(String(value), typeof precision === 'string' ? precision : 'day');
    }
    if (field === 'notes' || field === 'conditionNote') return `"${clip(String(value))}"`;
    if (typeof value === 'object') return clip(JSON.stringify(value));
    return clip(String(value).replace(/_/g, ' '));
  };

  const fieldLines = (changes: Record<string, [unknown, unknown]>): string[] => {
    const lines: string[] = [];
    for (const [field, pair] of Object.entries(changes)) {
      if (HIDDEN.has(field)) continue;
      if (field.startsWith('attachment.')) continue;
      const label = FIELDS[field];
      if (!label) continue;
      const [before, after] = pair;
      lines.push(
        before === null || before === undefined || before === ''
          ? `${label}: ${show(field, after, changes, 1)}`
          : `${label}: ${show(field, before, changes, 0)} → ${show(field, after, changes, 1)}`,
      );
    }
    return lines;
  };

  const fileLines = (changes: Record<string, [unknown, unknown]>): { title: string; lines: string[] } | null => {
    const lines: string[] = [];
    let added = 0;
    let removed = 0;
    for (const [field, [before, after]] of Object.entries(changes)) {
      if (!field.startsWith('attachment.')) continue;
      const what = field.slice('attachment.'.length);
      // attachment.<tag> = a file linked (after = its name) or unlinked (before = its id).
      if ((ATTACHMENT_TAGS as readonly string[]).includes(what)) {
        if (before === null && after !== null) {
          added++;
          lines.push(names.get(String(after)) ?? String(after));
        } else if (after === null && before !== null) {
          removed++;
          lines.push(names.get(String(before)) ?? 'a file');
        }
      } else if (what === 'isPrimary' && after === true) lines.push('Made the main photo');
      else if (what === 'caption') lines.push(`Caption: ${after ? `"${clip(String(after))}"` : '—'}`);
      else if (what === 'isShareable') lines.push(after ? 'Marked shareable' : 'No longer shareable');
    }
    if (lines.length === 0) return null;
    const title =
      added && !removed
        ? added === 1
          ? 'Photo or file added'
          : 'Photos or files added'
        : removed && !added
          ? 'Photo or file removed'
          : 'Photos and files changed';
    return { title, lines };
  };

  const updateBatches = importRows.filter((r) => r.action === 'updated' && r.appliedAt !== null);
  const createdBy = importRows.find((r) => r.action === 'created');
  const out: HistoryEntry[] = [];
  let addedFromAudit = false;

  for (const a of audits) {
    const person = who(a.actorKind, a.actorUserId, a.actorTokenId);
    if (a.action === 'create') {
      addedFromAudit = true;
      const status = a.changes.status?.[1];
      const as = typeof status === 'string' ? (STATUS[status] ?? status).toLowerCase() : null;
      out.push({
        id: a.id,
        at: a.occurredAt,
        who: person,
        kind: 'added',
        // "Given by Sam's collection (as owned)" for an item that came from another collection.
        title:
          typeof a.changes.transferred?.[1] === 'string'
            ? `${a.changes.transferred[1]}${as ? ` (as ${as})` : ''}`
            : createdBy
              ? `Imported${as ? ` as ${as}` : ''}`
              : a.actorKind === 'token' && status === 'draft'
                ? 'Added by Claude or an app, as a draft'
                : `Added${as ? ` as ${as}` : ''}`,
        lines: createdBy
          ? [
              [
                createdBy.file ? `From ${createdBy.file}` : 'From a spreadsheet',
                createdBy.sheet && `sheet "${createdBy.sheet}"`,
                createdBy.row !== null && `row ${createdBy.row}`,
              ]
                .filter(Boolean)
                .join(', '),
            ]
          : [],
      });
      continue;
    }
    if (a.action === 'delete') {
      out.push({ id: a.id, at: a.occurredAt, who: person, kind: 'trashed', title: 'Moved to the trash', lines: [] });
      continue;
    }
    if (a.action === 'restore') {
      out.push({
        id: a.id,
        at: a.occurredAt,
        who: person,
        kind: 'restored',
        title: 'Restored from the trash',
        lines: [],
      });
      continue;
    }
    const files = fileLines(a.changes);
    if (files) out.push({ id: `${a.id}:files`, at: a.occurredAt, who: person, kind: 'files', ...files });
    const lines = fieldLines(a.changes);
    if (lines.length === 0) continue;
    const batch = updateBatches.find((b) => Math.abs((b.appliedAt as number) - a.occurredAt) <= IMPORT_WINDOW_MS);
    out.push({
      id: a.id,
      at: a.occurredAt,
      who: person,
      kind: 'edited',
      title: batch ? `Updated from a spreadsheet${batch.file ? ` (${batch.file})` : ''}` : 'Edited',
      lines,
    });
  }

  for (const e of events) {
    const person = e.actorUserId ? (userName.get(e.actorUserId) ?? null) : null;
    if (e.kind === 'status') {
      if (!e.fromStatus && addedFromAudit) continue; // the "Added" entry says it
      out.push({
        id: e.id,
        at: e.occurredAt,
        who: person,
        kind: 'status',
        title: e.fromStatus
          ? `${STATUS[e.fromStatus] ?? e.fromStatus} → ${STATUS[e.toStatus ?? ''] ?? e.toStatus}`
          : `Added as ${(STATUS[e.toStatus ?? ''] ?? String(e.toStatus)).toLowerCase()}`,
        lines: [e.effectiveOn && `On ${e.effectiveOn}`, e.reason].filter((x): x is string => !!x),
      });
    } else {
      const label = (on: string | null) => (on ? etaLabel(on, e.etaPrecision) : 'not known');
      const later = e.fromEtaOn && e.toEtaOn && e.toEtaOn > e.fromEtaOn;
      out.push({
        id: e.id,
        at: e.occurredAt,
        who: person,
        kind: 'eta',
        title: later ? 'Pushed back' : 'Expected date changed',
        lines: [`${label(e.fromEtaOn)} → ${label(e.toEtaOn)}`, e.reason].filter((x): x is string => !!x),
      });
    }
  }

  for (const a of related) {
    const person = who(a.actorKind, a.actorUserId, a.actorTokenId);
    if (a.targetType === 'valuations') {
      const kind = a.changes.kind;
      const amount = a.changes.amountMinor;
      const currency = valuationRows.find((v) => v.id === a.targetId)?.currency;
      const label = VALUE_KINDS[String(kind?.[1] ?? kind?.[0] ?? '')] ?? 'Value';
      out.push({
        id: a.id,
        at: a.occurredAt,
        who: person,
        kind: 'value',
        title: a.action === 'create' ? `${label} added` : a.action === 'delete' ? `${label} removed` : 'Value changed',
        lines: amount
          ? [
              a.action === 'update'
                ? `${money(amount[0], a.changes.currency?.[0] ?? currency)} → ${money(amount[1], a.changes.currency?.[1] ?? currency)}`
                : money(a.action === 'delete' ? amount[0] : amount[1], currency),
            ]
          : [],
      });
    } else {
      const eta = a.changes.eta;
      const precision = a.changes.precision;
      const resolution = a.changes.resolution?.[1];
      out.push({
        id: a.id,
        at: a.occurredAt,
        who: person,
        kind: 'suggestion',
        title:
          a.action === 'create'
            ? 'New expected date suggested'
            : resolution === 'accepted'
              ? 'Suggested date accepted'
              : 'Suggested date dismissed',
        lines:
          a.action === 'create' && eta?.[1]
            ? [etaLabel(String(eta[1]), typeof precision?.[1] === 'string' ? precision[1] : 'day')]
            : [],
      });
    }
  }

  return out.sort((x, y) => y.at - x.at || y.id.localeCompare(x.id));
}
