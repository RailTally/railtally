// Shapes of the item and product API responses the item screens use.

import i18n, { labelMap } from '../i18n/index.ts';
import type { Category, Status } from './queries.ts';

export interface ProductView {
  id: string;
  version: number;
  category: Category;
  name: string;
  manufacturerId: string | null;
  productLineId: string | null;
  catalogNumberRaw: string | null;
  scaleId: string | null;
  trackSystemId: string | null;
  factoryRoadNameId: string | null;
  factoryRoadNumber: string | null;
  factoryReportingMark: string | null;
  factoryPaintSchemeId: string | null;
  piecesPerPack: number;
  /** A set's piece sold only in the set: no product number of its own (2026-12-12). */
  soldOnlyInSet?: boolean;
  deletedAt: number | null;
  identifiers?: { kind: string; value: string }[];
  /** What a pack, set or variety pack holds (the product's own page and form). */
  contents?: { childProductId: string; quantity: number; childName: string; childCategory: Category }[];
  /** `community` when copied from the community catalog. */
  source?: 'local' | 'community';
  /** Credit line for CC BY catalog data (shown with the product). */
  communityCredit?: string | null;
}

type Detail = Record<string, unknown> | null;

export interface ItemView {
  slipCount: number;
  /** Road name, number, mark and paint change only through a modification. */
  roadLocked: boolean;
  id: string;
  version: number;
  category: Category;
  productId: string | null;
  name: string | null;
  trackingMode: 'unit' | 'lot';
  role: 'normal' | 'pack';
  partOfItemId: string | null;
  status: Status;
  statusChangedAt: number;
  draftSource: string | null;
  etaOn: string | null;
  etaPrecision: 'day' | 'month' | 'quarter' | 'year' | null;
  wishlistMaxPriceMinor: number | null;
  wishlistCurrency: string | null;
  wishlistPriority: number | null;
  deliveredRoadNameId: string | null;
  deliveredRoadNumber: string | null;
  deliveredReportingMark: string | null;
  currentRoadNameId: string | null;
  currentRoadNumber: string | null;
  currentReportingMark: string | null;
  currentPaintSchemeId: string | null;
  isWeathered: boolean;
  conditionGrade: number | null;
  conditionNote: string | null;
  packagingTypeId: string | null;
  boxConditionGrade: number | null;
  locationId: string | null;
  ownerMemberId: string | null;
  serialNumber: string | null;
  /** Scanned off the box, not yet confirmed (3.5). */
  boxBarcode: string | null;
  acquisitionType: string;
  acquiredOn: string | null;
  acquiredPrecision: 'day' | 'month' | 'quarter' | 'year' | null;
  costStatus: string;
  estimatedCostMinor: number | null;
  estimatedCostCurrency: string | null;
  /** Price kept on the item when it is on no order. */
  pricePaidMinor: number | null;
  pricePaidCurrency: string | null;
  forSale: boolean;
  askingPriceMinor: number | null;
  askingCurrency: string | null;
  saleNote: string | null;
  notes: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  equipment: Detail;
  locomotive: Detail;
  structure: Detail;
  electronics: Detail;
  tagIds: string[];
}

/** One line of an item's change history (GET /items/:id/history). */
export interface HistoryEntry {
  id: string;
  at: number;
  who: string | null;
  kind: 'added' | 'edited' | 'status' | 'eta' | 'trashed' | 'restored' | 'files' | 'value' | 'suggestion';
  title: string;
  lines: string[];
}

export interface ItemEvent {
  id: string;
  kind: 'status' | 'eta';
  fromStatus: Status | null;
  toStatus: Status | null;
  fromEtaOn: string | null;
  toEtaOn: string | null;
  occurredAt: number;
  effectiveOn: string | null;
  reason: string | null;
}

export interface Modification {
  id: string;
  version: number;
  kind: string;
  performedOn: string | null;
  performedPrecision: string | null;
  performedBy: string;
  performedByName: string | null;
  description: string | null;
  changes: { field: string; before: unknown; after: unknown }[];
  costMinor: number | null;
  costCurrency: string | null;
  groupId: string | null;
  createdAt: number;
}

export interface ItemPurchase {
  orderId: string;
  orderNumber: string | null;
  orderedOn: string;
  currency: string;
  lineId: string;
  lineTotalMinor: number;
  extrasMinor: number;
  shippingMinor: number;
  taxMinor: number;
  feesMinor: number;
  discountMinor: number;
  retailerName: string | null;
  otherLines: number;
  /** Preordered on another order and billed on this one. */
  preorderedOn: { orderId: string; orderNumber: string | null } | null;
}

export interface ItemCost {
  currency: string;
  totalMinor: number | null;
  estimated: boolean;
  unknownBecause: string[];
  parts: { source: string; amountMinor: number; currency: string; baseMinor: number | null }[];
}

/** Which detail sections a category has (mirrors core's DETAILS_FOR_CATEGORY). */
export const DETAILS_FOR_CATEGORY: Record<Category, ('equipment' | 'locomotive' | 'structure' | 'electronics')[]> = {
  locomotive: ['locomotive', 'equipment'],
  rolling_stock: ['equipment'],
  structure: ['structure'],
  electronics: ['electronics'],
  track: [],
  scenery: [],
  vehicle: [],
  figure: [],
  accessory: [],
};

/** Statuses in which the current road name/number may be typed directly (core rule). */
export const ROAD_EDITABLE: Status[] = ['draft', 'wishlist', 'preordered'];

/**
 * Whether the item form may offer the current road name, number, mark and paint (a new item
 * always). The server's `roadLocked` also covers a preorder whose road a modification changed,
 * as after an undone acquisition (Codex adversarial review 2026-12-09, batch 7).
 */
export function roadFieldsEditable(item: Pick<ItemView, 'status' | 'roadLocked'> | null | undefined): boolean {
  return !item || (ROAD_EDITABLE.includes(item.status) && !item.roadLocked);
}

/** Allowed status moves (mirrors core's TRANSITIONS, for offering only valid choices). */
export const NEXT_STATUSES: Record<Status, Status[]> = {
  draft: ['wishlist', 'preordered', 'owned', 'sold', 'traded', 'given_away', 'lost', 'disposed'],
  wishlist: ['preordered', 'owned'],
  preordered: ['owned', 'wishlist'],
  owned: ['sold', 'traded', 'given_away', 'lost', 'disposed'],
  sold: ['owned'],
  traded: ['owned'],
  given_away: ['owned'],
  lost: ['owned'],
  disposed: ['owned'],
};

/** Words for fixed value lists, in the current language (src/locales/<language>/labels.json). */
export const LABELS = {
  dccStatus: labelMap('labels:dccStatus', ['dc_only', 'dcc_ready', 'dcc_installed', 'dcc_sound']),
  decoderInstall: labelMap('labels:decoderInstall', ['factory', 'drop_in', 'hardwired']),
  buildState: labelMap('labels:buildState', ['unbuilt', 'in_progress', 'built', 'installed']),
  construction: labelMap('labels:construction', ['kit', 'built_up', 'scratchbuilt', 'kitbash']),
  partsComplete: labelMap('labels:partsComplete', ['complete', 'incomplete', 'unknown']),
  acquisitionType: labelMap('labels:acquisitionType', [
    'purchase',
    'gift',
    'trade',
    'inherited',
    'built',
    'found',
    'unknown',
  ]),
  costStatus: labelMap('labels:costStatus', ['paid', 'gift', 'free', 'unknown', 'estimated']),
};

export const options = (map: Record<string, string>) => Object.entries(map).map(([value, label]) => ({ value, label }));

/** Wishlist priority: 1 = high (decided 2026-11-25); stored as a number so finer levels can come later. */
export const PRIORITY_LABELS = labelMap('labels:priority', ['1', '2', '3']) as Record<number, string>;

/** A fuzzy date for reading: "Mar 15, 2027", "March 2027", "Q1 2027", "2027". */
export function fuzzyDateLabel(on: string | null, precision: string | null): string | null {
  if (!on) return null;
  const d = new Date(`${on}T00:00:00Z`);
  if (precision === 'year') return on.slice(0, 4);
  if (precision === 'quarter')
    return i18n.t('labels:quarter', { quarter: Math.floor(d.getUTCMonth() / 3) + 1, year: on.slice(0, 4) });
  if (precision === 'month')
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', timeZone: 'UTC' });
  return d.toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
}

export interface ItemSale {
  orderId: string;
  orderedOn: string;
  buyerName: string | null;
  currency: string;
  priceMinor: number;
  proceedsMinor: number;
  gainMinor: number | null;
  baseCurrency: string;
}
