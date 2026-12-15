// Words people read for the fixed value lists in packages/shared. The words themselves are in
// src/locales/<language>/labels.json; these maps read them in the current language each time.
// Keep in sync with enums.ts: the Record types make TypeScript complain when a value is added
// there and not here.

import { CATEGORIES, ITEM_STATUSES, REGION_KEYS, ROAD_NAME_KINDS } from '@railtally/shared';
import { labelMap } from '../i18n/index.ts';

type Category = (typeof CATEGORIES)[number];
type Status = (typeof ITEM_STATUSES)[number];

export const CATEGORY_LABELS: Record<Category, string> = labelMap('labels:category', CATEGORIES);

/** Sidebar and page titles. */
export const CATEGORY_PLURALS: Record<Category, string> = labelMap('labels:categoryPlural', CATEGORIES);

/** URL segment per category (/c/<id>/locomotives). */
export const CATEGORY_SLUGS: Record<Category, string> = {
  locomotive: 'locomotives',
  rolling_stock: 'rolling-stock',
  structure: 'structures',
  track: 'track',
  electronics: 'electronics',
  scenery: 'scenery',
  vehicle: 'vehicles',
  figure: 'figures',
  accessory: 'accessories',
};

export const categoryFromSlug = (slug: string | undefined): Category | undefined =>
  (Object.entries(CATEGORY_SLUGS) as [Category, string][]).find(([, s]) => s === slug)?.[0];

/** Road name kinds (TypeScript complains if packages/shared adds one and this misses it). */
export const ROAD_KIND_LABELS: Record<(typeof ROAD_NAME_KINDS)[number], string> = labelMap(
  'labels:roadKind',
  ROAD_NAME_KINDS,
);
/** Road name kinds as options; each label reads the current language when it's shown. */
export const roadKindOptions = () =>
  ROAD_NAME_KINDS.map((value) => ({
    value,
    get label() {
      return ROAD_KIND_LABELS[value];
    },
  }));

export const STATUS_LABELS: Record<Status, string> = labelMap('labels:status', ITEM_STATUSES);

export const ROLE_LABELS: Record<'owner' | 'editor' | 'viewer', string> = labelMap('labels:role', [
  'owner',
  'editor',
  'viewer',
]);

export const REGION_LABELS: Record<(typeof REGION_KEYS)[number], string> = labelMap('labels:region', REGION_KEYS);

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
const VIEW_LABELS = labelMap('labels:statusView', [
  'owned',
  'preordered',
  'wishlist',
  'for_sale',
  'draft',
  'gone',
  'all',
]);
export const STATUS_VIEWS: {
  value: keyof typeof VIEW_LABELS;
  readonly label: string;
  statuses: Status[];
  /** Only items marked for sale (FS1). */
  forSale: boolean;
}[] = (
  [
    { value: 'owned', statuses: ['owned'] },
    { value: 'preordered', statuses: ['preordered'] },
    { value: 'wishlist', statuses: ['wishlist'] },
    { value: 'for_sale', statuses: ['owned'], forSale: true },
    { value: 'draft', statuses: ['draft'] },
    { value: 'gone', statuses: ['sold', 'traded', 'given_away', 'lost', 'disposed'] },
    { value: 'all', statuses: [] },
  ] as const
).map((v) => ({
  value: v.value,
  statuses: [...v.statuses],
  forSale: 'forSale' in v && v.forSale,
  get label() {
    return VIEW_LABELS[v.value];
  },
}));

export const categoryOptions = () =>
  (Object.entries(CATEGORY_LABELS) as [Category, string][]).map(([value, label]) => ({ value, label }));
