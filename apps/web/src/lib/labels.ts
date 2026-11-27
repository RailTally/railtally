// Words people read for the fixed value lists in packages/shared. Keep in sync with enums.ts:
// the Record types make TypeScript complain when a value is added there and not here.

import type { CATEGORIES, ITEM_STATUSES, ROAD_NAME_KINDS } from '@railtally/shared';

type Category = (typeof CATEGORIES)[number];
type Status = (typeof ITEM_STATUSES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  locomotive: 'Locomotive',
  rolling_stock: 'Rolling stock',
  structure: 'Structure',
  track: 'Track',
  electronics: 'Electronics',
  accessory: 'Accessory',
};

/** Sidebar and page titles. */
export const CATEGORY_PLURALS: Record<Category, string> = {
  locomotive: 'Locomotives',
  rolling_stock: 'Rolling stock',
  structure: 'Structures',
  track: 'Track',
  electronics: 'Electronics',
  accessory: 'Accessories',
};

/** URL segment per category (/c/<id>/locomotives). */
export const CATEGORY_SLUGS: Record<Category, string> = {
  locomotive: 'locomotives',
  rolling_stock: 'rolling-stock',
  structure: 'structures',
  track: 'track',
  electronics: 'electronics',
  accessory: 'accessories',
};

export const categoryFromSlug = (slug: string | undefined): Category | undefined =>
  (Object.entries(CATEGORY_SLUGS) as [Category, string][]).find(([, s]) => s === slug)?.[0];

/** Road name kinds (TypeScript complains if packages/shared adds one and this misses it). */
export const ROAD_KIND_LABELS: Record<(typeof ROAD_NAME_KINDS)[number], string> = {
  class1: 'Class I',
  regional: 'Regional',
  shortline: 'Shortline',
  leasing: 'Leasing company',
  private_owner: 'Shipper / private owner',
  fictional: 'Fictional / freelanced',
  fantasy: 'Fantasy (real name, never ran it)',
};
export const roadKindOptions = () => Object.entries(ROAD_KIND_LABELS).map(([value, label]) => ({ value, label }));

export const STATUS_LABELS: Record<Status, string> = {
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

export const STATUS_COLORS: Record<Status, string> = {
  draft: 'gray',
  wishlist: 'blue',
  preordered: 'brass',
  owned: 'rtgreen',
  sold: 'gray',
  traded: 'gray',
  given_away: 'gray',
  lost: 'red',
  disposed: 'gray',
};

/** The status tabs on the item list. */
export const STATUS_VIEWS: { value: string; label: string; statuses: Status[] }[] = [
  { value: 'owned', label: 'Owned', statuses: ['owned'] },
  { value: 'preordered', label: 'Preordered', statuses: ['preordered'] },
  { value: 'wishlist', label: 'Wishlist', statuses: ['wishlist'] },
  { value: 'draft', label: 'Drafts', statuses: ['draft'] },
  { value: 'gone', label: 'Sold or gone', statuses: ['sold', 'traded', 'given_away', 'lost', 'disposed'] },
  { value: 'all', label: 'All', statuses: [] },
];

export const categoryOptions = () =>
  (Object.entries(CATEGORY_LABELS) as [Category, string][]).map(([value, label]) => ({ value, label }));
