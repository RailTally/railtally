// Printed lists (PL1, design "For-sale list and printed lists", approved 2026-12-14): the items
// list as it is on screen (tab, category, filters, search) turned into rows for a PDF. Two
// layouts share these rows: a pocket list to carry to a show (one line per item, grouped by
// road name) and a full table with the screen's column order.
//
// Prices are off unless asked for (choice 8): without them no amount of money reaches the
// rows at all, so a list left on a show table can't tell anyone what you paid or would pay.

import type { Db } from '@railtally/db';
import { collections } from '@railtally/db/schema';
import { CATEGORIES, ITEM_STATUSES } from '@railtally/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { id } from './common.ts';
import { CoreError } from './errors.ts';
import { getAttachment } from './files/service.ts';
import type { InsuranceFile } from './insurance.ts';
import { listItems } from './items/service.ts';
import { type ItemSummary, summarizeItems, withPricing } from './items/summaries.ts';
import { msg } from './messages.ts';
import { getReference } from './reference/service.ts';
import { type EntryState, entryName, type ProgressCount, seriesProgress } from './series/service.ts';
import { listSeriesOverview } from './series/views.ts';
import { parseInput } from './validation.ts';

/** Full-table columns, by the items list's column keys (the screen's order is kept). */
export const PRINT_COLUMNS = [
  'displayName',
  'road',
  'manufacturerName',
  'catalogNumber',
  'scaleName',
  'locationName',
  'ownerName',
  'status',
  'eta',
  'slips',
  'retailer',
  'due',
  'maxPrice',
  'priority',
  'asking',
  'cost',
  'value',
] as const;
export type PrintColumn = (typeof PRINT_COLUMNS)[number];
/** Columns that show money: left out unless prices are ticked. */
export const MONEY_COLUMNS: readonly PrintColumn[] = ['due', 'maxPrice', 'asking', 'cost', 'value'];

export const PrintListOptions = z.strictObject({
  layout: z.enum(['pocket', 'table']).default('pocket'),
  /** road: road name and number (default); maker: maker and product number; screen: `ids` order. */
  order: z.enum(['road', 'maker', 'screen']).default('road'),
  prices: z.boolean().default(false),
  photos: z.boolean().default(false),
  statuses: z.array(z.enum(ITEM_STATUSES)).max(ITEM_STATUSES.length).default([]),
  forSale: z.boolean().optional(),
  category: z.enum(CATEGORIES).optional(),
  locationId: id.optional(),
  tagId: id.optional(),
  seriesId: id.optional(),
  ownerMemberId: z.string().max(40).optional(),
  q: z.string().max(200).optional(),
  /** The screen's sorted item ids, for order "screen". Items not in it follow at the end. */
  ids: z.array(id).max(50_000).optional(),
  /** The full table's columns in the screen's order. */
  columns: z.array(z.enum(PRINT_COLUMNS)).max(PRINT_COLUMNS.length).optional(),
  title: z.string().max(120).optional(),
  paper: z.enum(['letter', 'a4']).default('letter'),
});
export type PrintListOptionsInput = z.input<typeof PrintListOptions>;
export type PrintListSettings = z.output<typeof PrintListOptions>;

export interface PrintListRow {
  itemId: string;
  /** The heading a pocket list groups under: the road name, else the mark, else ''. */
  group: string;
  summary: ItemSummary;
  /** Club collections: the owner's initials ("JS"), null for the collection's own. */
  ownerInitials: string | null;
  /** Full table with Photos ticked: the item's main photo. */
  photo: InsuranceFile | null;
}

export interface PrintList {
  collectionName: string;
  generatedAt: number;
  settings: PrintListSettings;
  /** The full table's columns after the prices rule: money columns only with prices ticked. */
  columns: PrintColumn[];
  rows: PrintListRow[];
  /** True when any row has an owner, so the pocket list shows initials. */
  withOwners: boolean;
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const cmp = (a: string | null | undefined, b: string | null | undefined) => {
  // Blanks sort last, so "no road" items come after the lettered ones.
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return collator.compare(a, b);
};

export function initials(name: string | null | undefined): string | null {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const letters = words.length === 1 ? (words[0] ?? '').slice(0, 2) : words.map((w) => w[0]).join('');
  return letters.slice(0, 3).toUpperCase();
}

/** Every item the list shows, in the asked order, without money unless prices are ticked. */
export function printList(db: Db, collectionId: string, input: unknown = {}): PrintList {
  const opts = parseInput(PrintListOptions, input);
  const collection = db.select().from(collections).where(eq(collections.id, collectionId)).get();
  if (!collection) throw new CoreError('not_found', msg('insurance.suchCollection'));

  const listOpts = {
    status: opts.statuses.length ? opts.statuses : undefined,
    forSale: opts.forSale,
    category: opts.category,
    locationId: opts.locationId,
    tagId: opts.tagId,
    seriesId: opts.seriesId,
    ownerMemberId: opts.ownerMemberId,
    q: opts.q,
  };
  const found = [];
  for (let offset = 0; ; offset += 1000) {
    const got = listItems(db, collectionId, { ...listOpts, limit: 1000, offset });
    found.push(...got);
    if (got.length < 1000) break;
  }
  // As on screen: a preorder set is one row (its pieces are on the set's page); elsewhere the
  // pieces are listed and the set itself isn't.
  let summaries = summarizeItems(db, collectionId, found);
  if (opts.statuses.length === 1 && opts.statuses[0] === 'preordered') {
    const listed = new Set(summaries.map((s) => s.id));
    summaries = summaries.filter((s) => !(s.partOfItemId && listed.has(s.partOfItemId)));
  } else summaries = summaries.filter((s) => s.role !== 'pack');
  if (opts.prices) summaries = withPricing(db, collectionId, summaries);
  else summaries = summaries.map(withoutMoney);

  if (opts.order === 'road') {
    summaries.sort(
      (a, b) =>
        cmp(a.roadName ?? a.reportingMark, b.roadName ?? b.reportingMark) ||
        cmp(a.roadNumber, b.roadNumber) ||
        cmp(a.manufacturerName, b.manufacturerName) ||
        cmp(a.catalogNumber, b.catalogNumber),
    );
  } else if (opts.order === 'maker') {
    summaries.sort(
      (a, b) =>
        cmp(a.manufacturerName, b.manufacturerName) ||
        cmp(a.catalogNumber, b.catalogNumber) ||
        cmp(a.roadNumber, b.roadNumber),
    );
  } else if (opts.ids) {
    const at = new Map(opts.ids.map((x, i) => [x, i]));
    const last = opts.ids.length;
    summaries.sort((a, b) => (at.get(a.id) ?? last) - (at.get(b.id) ?? last));
  }

  const asked = opts.columns?.length
    ? opts.columns
    : (['displayName', 'road', 'manufacturerName', 'catalogNumber', 'scaleName', 'status'] as PrintColumn[]);
  let columns = [...new Set(asked)];
  if (opts.prices) {
    // "A tick adds price paid and value" (design): cost and value join the end if not shown.
    for (const c of ['cost', 'value'] as const) if (!columns.includes(c)) columns.push(c);
  } else columns = columns.filter((c) => !MONEY_COLUMNS.includes(c));

  const rows = summaries.map((s) => ({
    itemId: s.id,
    group: s.roadName ?? s.reportingMark ?? '',
    summary: s,
    ownerInitials: initials(s.ownerName),
    photo: opts.photos && opts.layout === 'table' ? photoOf(db, collectionId, s.primaryPhotoId) : null,
  }));
  return {
    collectionName: collection.name,
    generatedAt: Date.now(),
    settings: opts,
    columns,
    rows,
    withOwners: rows.some((r) => r.ownerInitials),
  };
}

function photoOf(db: Db, collectionId: string, attachmentId: string | null): InsuranceFile | null {
  if (!attachmentId) return null;
  try {
    const a = getAttachment(db, collectionId, attachmentId);
    if (!a.mimeType.startsWith('image/')) return null;
    return {
      attachmentId: a.id,
      sha256: a.sha256,
      mimeType: a.mimeType,
      filename: a.originalFilename,
      hasThumbnail: a.hasThumbnail,
    };
  } catch {
    return null;
  }
}

/** A summary with every amount of money taken out (prices not ticked). */
function withoutMoney(s: ItemSummary): ItemSummary {
  return {
    ...s,
    askingPriceMinor: null,
    askingCurrency: null,
    pricing: null,
    wishlistMaxPriceMinor: null,
    wishlistCurrency: null,
    pricePaidMinor: null,
    pricePaidCurrency: null,
    purchase: s.purchase ? { ...s.purchase, orderBalanceDueMinor: 0, itemBalanceDueMinor: 0, orderNumber: null } : null,
  };
}

// --- Series checklists (PL2) ------------------------------------------------------------

export interface ChecklistPlace {
  /** "#14 Ohio", or "Ohio" when unnumbered. */
  name: string;
  state: EntryState;
  /** Why a special run is special ("NCS members only"). */
  note: string | null;
}

export interface SeriesChecklist {
  id: string;
  name: string;
  maker: string | null;
  regular: ProgressCount;
  special: ProgressCount;
  places: ChecklistPlace[];
  specials: ChecklistPlace[];
}

export interface SeriesChecklists {
  collectionName: string;
  generatedAt: number;
  /** Letter for imperial collections, A4 for metric. */
  paper: 'letter' | 'a4';
  series: SeriesChecklist[];
}

/**
 * One series, or every series not hidden, as checklists to take to a show: each place with its
 * state (have, on order, wanted, missing), worked out from items as on the Series page.
 */
export function seriesChecklists(db: Db, collectionId: string, seriesId?: string | null): SeriesChecklists {
  const collection = db.select().from(collections).where(eq(collections.id, collectionId)).get();
  if (!collection) throw new CoreError('not_found', msg('insurance.suchCollection'));
  const chosen = seriesId
    ? [seriesId]
    : listSeriesOverview(db, collectionId)
        .filter((s) => !s.hidden)
        .map((s) => s.id);
  const out = chosen.map((id): SeriesChecklist => {
    const p = seriesProgress(db, collectionId, id);
    const row = getReference(db, collectionId, 'series', id);
    const makerId = typeof row.manufacturerId === 'string' ? row.manufacturerId : null;
    const maker = makerId ? referenceName(db, collectionId, makerId) : null;
    const place = (e: (typeof p.entries)[number]): ChecklistPlace => ({
      name: entryName(e.entry),
      state: e.state,
      note: e.entry.note,
    });
    return {
      id,
      name: row.name,
      maker,
      regular: p.regular,
      special: p.special,
      places: p.entries.filter((e) => e.entry.kind !== 'special').map(place),
      specials: p.entries.filter((e) => e.entry.kind === 'special').map(place),
    };
  });
  return {
    collectionName: collection.name,
    generatedAt: Date.now(),
    paper: collection.units === 'metric' ? 'a4' : 'letter',
    series: out,
  };
}

function referenceName(db: Db, collectionId: string, refId: string): string | null {
  try {
    return getReference(db, collectionId, 'manufacturer', refId).name;
  } catch {
    return null;
  }
}
