// Data hooks shared by screens. Query keys start with the collection id so switching
// collections never shows another collection's cached data.

import type { CATEGORIES, ITEM_STATUSES, LanguageCode } from '@railtally/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiAllPages, inCollection } from './api.ts';

export type Category = (typeof CATEGORIES)[number];
export type Status = (typeof ITEM_STATUSES)[number];

export interface ItemSummary {
  id: string;
  category: Category;
  status: Status;
  role: 'normal' | 'pack';
  trackingMode: 'unit' | 'lot';
  partOfItemId: string | null;
  displayName: string | null;
  productId: string | null;
  productName: string | null;
  manufacturerName: string | null;
  catalogNumber: string | null;
  scaleName: string | null;
  roadName: string | null;
  reportingMark: string | null;
  letteredMark: string | null;
  roadNumber: string | null;
  locationName: string | null;
  conditionGrade: number | null;
  forSale: boolean;
  askingPriceMinor: number | null;
  askingCurrency: string | null;
  saleNote: string | null;
  /** For sale tab only: cost (base currency) and latest value. */
  pricing: {
    costMinor: number | null;
    costCurrency: string;
    valueMinor: number | null;
    valueCurrency: string | null;
  } | null;
  etaOn: string | null;
  etaPrecision: 'day' | 'month' | 'quarter' | 'year' | null;
  slipCount: number;
  wishlistMaxPriceMinor: number | null;
  pricePaidMinor: number | null;
  pricePaidCurrency: string | null;
  acquiredOn: string | null;
  wishlistCurrency: string | null;
  wishlistPriority: number | null;
  purchase: {
    orderId: string;
    retailerName: string | null;
    orderNumber: string | null;
    currency: string;
    /** The whole order's balance due. */
    orderBalanceDueMinor: number;
    /** What is still owed on this item alone. */
    itemBalanceDueMinor: number;
  } | null;
  primaryPhotoId: string | null;
  /** Club collections: who owns it (null = the collection). */
  ownerMemberId: string | null;
  ownerName: string | null;
  /** "Boxcar · 50' boxcar" when the item has a car type (shown instead of the model text). */
  carType: string | null;
  prototypeModel: string | null;
  /** Preorders: upcoming, due (inside its expected period) or late (period over). */
  etaTiming: 'upcoming' | 'due' | 'late' | null;
  /** A new expected date Claude suggested, waiting for Accept or Dismiss. */
  etaSuggestion: { id: string; label: string; sourceUrl: string | null; note: string | null } | null;
  createdAt: number;
  updatedAt: number;
}

export interface RefRow {
  id: string;
  name: string;
  aliases: string[];
  hidden: boolean;
  version: number;
  scaleIds: string[] | null;
  [key: string]: unknown;
}

export interface ItemFilters {
  statuses: Status[];
  category?: string;
  locationId?: string;
  tagId?: string;
  seriesId?: string;
  /** An item owner's id, or 'collection' for items with no owner. */
  ownerMemberId?: string;
  /** Only items marked for sale (the For sale tab). */
  forSale?: boolean;
  q?: string;
}

export function useItemSummaries(collectionId: string, f: ItemFilters) {
  const params = new URLSearchParams({ view: 'summary' });
  if (f.statuses.length) params.set('status', f.statuses.join(','));
  if (f.category) params.set('category', f.category);
  if (f.locationId) params.set('locationId', f.locationId);
  if (f.tagId) params.set('tagId', f.tagId);
  if (f.seriesId) params.set('seriesId', f.seriesId);
  if (f.ownerMemberId) params.set('ownerMemberId', f.ownerMemberId);
  if (f.forSale) params.set('forSale', 'true');
  if (f.q?.trim()) params.set('q', f.q.trim());
  return useQuery({
    queryKey: [collectionId, 'items', 'summary', params.toString()],
    queryFn: () => apiAllPages<ItemSummary>(inCollection(collectionId, '/items'), params),
    placeholderData: keepPreviousData,
  });
}

export function useReferenceList(
  collectionId: string,
  kind: string,
  opts: {
    mine?: boolean;
    hidden?: boolean;
    manufacturerId?: string | null;
    category?: string | null;
    enabled?: boolean;
  } = {},
) {
  const params = new URLSearchParams();
  // "Mine" = the collection's My scales and My regions (each applies only where it makes sense).
  if (opts.mine) {
    params.set('scales', 'mine');
    params.set('regions', 'mine');
  }
  if (opts.hidden) params.set('hidden', '1');
  if (opts.manufacturerId) params.set('manufacturerId', opts.manufacturerId);
  if (opts.category) params.set('category', opts.category);
  return useQuery({
    queryKey: [collectionId, 'reference', kind, params.toString()],
    queryFn: async () =>
      (await api<{ items: RefRow[] }>(inCollection(collectionId, `/reference/${kind}?${params}`))).items,
    staleTime: 60_000,
    enabled: opts.enabled ?? true,
  });
}

export interface CollectionSettings {
  collection: {
    id: string;
    name: string;
    baseCurrency: string;
    units: 'imperial' | 'metric';
    kind: 'personal' | 'club' | 'museum';
    timezone: string;
    version: number;
  };
  settings: {
    'display.condition_scale': 'plain' | 'collector';
    'spend_tracking.enabled': boolean;
    'items.default_scale_id': string | null;
    'scales.mine': string[];
    'regions.mine': string[];
    'display.hidden_categories': Category[];
    'insurance.default_value_kind': 'replacement' | 'actual_cash' | 'both';
    'import.date_order': 'auto' | 'mdy' | 'dmy';
  };
  /** Install-wide switches (only administrators change them). */
  install: {
    onlineLookup: boolean;
    catalogLookup: boolean;
    /** As stored: sending also needs catalogLookup. */
    catalogSubmit: boolean;
    /** This install has sent to the catalog before (it has a submit key). */
    catalogSent: boolean;
    updateCheck: boolean;
  };
}

/** The signed-in person's own preferences (they follow the account to every device). */
export interface Preferences {
  'items.column_order': Record<string, string[]>;
  /** null = automatic (the browser's language). */
  'display.language': LanguageCode | null;
}

const PREFERENCES_KEY = ['me', 'preferences'];

export function usePreferences() {
  return useQuery({
    queryKey: PREFERENCES_KEY,
    queryFn: async () => (await api<{ preferences: Preferences }>('/api/me/preferences')).preferences,
    staleTime: 5 * 60_000,
  });
}

/** Saves some preferences: shown straight away, then stored; a failed save reloads them. */
export function useSavePreferences() {
  const queryClient = useQueryClient();
  return (patch: Partial<Preferences>) => {
    queryClient.setQueryData<Preferences>(PREFERENCES_KEY, (old) =>
      old ? { ...old, ...patch } : (patch as Preferences),
    );
    api<{ preferences: Preferences }>('/api/me/preferences', { method: 'PATCH', body: patch })
      .then((r) => queryClient.setQueryData(PREFERENCES_KEY, r.preferences))
      .catch(() => queryClient.invalidateQueries({ queryKey: PREFERENCES_KEY }));
  };
}

export function useSettings(collectionId: string) {
  return useQuery({
    queryKey: [collectionId, 'settings'],
    queryFn: () => api<CollectionSettings>(inCollection(collectionId, '/settings')),
    staleTime: 60_000,
  });
}

/**
 * Does a list entry match typed search text? Looks at the name, other names (aliases), a road
 * name's reporting mark ("NATX") and a code (car types' AAR code). Used by the Lists page and
 * every list dropdown, so searching works the same everywhere.
 */
export function refMatches(r: RefRow, search: string): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  const fields = [r.name, ...r.aliases, r.reportingMark, r.code];
  return fields.some((f) => typeof f === 'string' && f.toLowerCase().includes(needle));
}

/**
 * Install-wide settings (such as whether anything was ever sent to the community catalog) are
 * read with each collection's settings: refetch them all after a change (Antigravity R3).
 */
export function useRefreshInstallSettings(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ predicate: (q) => q.queryKey[1] === 'settings' });
}
