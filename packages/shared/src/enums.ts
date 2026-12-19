// Fixed value lists. Each one is enforced by a CHECK constraint in the database
// (generated automatically from these arrays) and validated again in core.
// Adding a value means a new migration: run `npm run db:generate`.
// User-extendable lists (car types, couplers, tags…) are NOT here; they live in
// the reference tables. See docs/data-model.md §1 "Enums".

// --- Accounts -----------------------------------------------------------
export const COLLECTION_KINDS = ['personal', 'club', 'museum'] as const;
export const UNIT_SYSTEMS = ['imperial', 'metric'] as const;
export const IDENTITY_PROVIDERS = ['local', 'oidc', 'trusted_header'] as const;
export const MEMBERSHIP_ROLES = ['owner', 'editor', 'viewer'] as const;
/** Roles an invite link can give (owners are made by changing a member's role). */
export const INVITE_ROLES = ['editor', 'viewer'] as const;
export const TOKEN_SCOPES = ['read', 'write:draft', 'write'] as const;

// --- Shared -------------------------------------------------------------
export const DATE_PRECISIONS = ['day', 'month', 'quarter', 'year'] as const;
export const CATEGORIES = [
  'locomotive',
  'rolling_stock',
  'structure',
  'track',
  'electronics',
  'scenery',
  'vehicle',
  'figure',
  'accessory',
] as const;

// --- Reference lists ----------------------------------------------------
export const REFERENCE_ORIGINS = ['seed', 'user', 'community'] as const;
export const TRACK_GAUGE_KINDS = ['standard', 'narrow', 'broad'] as const;
// private_owner = a shipper with its own cars (Pabst, Dow); leasing = owns cars and rents them out (GATX, TTX).
export const ROAD_NAME_KINDS = [
  'class1',
  'regional',
  'shortline',
  'leasing',
  'private_owner',
  'fictional',
  'fantasy',
] as const;
export const SUCCESSION_KINDS = ['merger', 'acquisition', 'rename'] as const;
export const RETAILER_KINDS = [
  'store',
  'online',
  'show_vendor',
  'private_party',
  'manufacturer_direct',
  'auction',
  'marketplace',
] as const;
export const LOCATION_KINDS = [
  'room',
  'storage',
  'container',
  'slot',
  'layout',
  'club',
  'loaned_out',
  'away_for_service',
  'other',
] as const;
export const REFERENCE_LIST_KEYS = [
  'car_type',
  'prototype_model',
  'coupler_type',
  'wheel_type',
  'axle_length',
  'decoder_model',
  'track_system',
  'paint_scheme',
  'packaging_type',
  'electronics_role',
  'expense_category',
  'tag',
] as const;

// --- Catalog ------------------------------------------------------------
export const PRODUCT_SOURCES = ['local', 'community'] as const;
export const IDENTIFIER_KINDS = ['upc', 'ean', 'jan', 'mfr_sku', 'retailer_sku'] as const;
/** Where a product the collection made stands with the community catalog (data-model §13 2026-12-11). */
/** A series entry: the main run, or a special run counted apart (members-only cars; data-model §4 series). */
export const SERIES_ENTRY_KINDS = ['regular', 'special'] as const;
export type SeriesEntryKind = (typeof SERIES_ENTRY_KINDS)[number];
export const CATALOG_SEND_STATES = ['none', 'dismissed', 'submitted', 'approved', 'rejected'] as const;
export type CatalogSendState = (typeof CATALOG_SEND_STATES)[number];
/** A photo sent to the community catalog (docs/community-catalog.md §6.9). */
export const CATALOG_PHOTO_STATES = ['pending', 'approved', 'rejected', 'removed'] as const;
export type CatalogPhotoState = (typeof CATALOG_PHOTO_STATES)[number];

// --- Holdings -----------------------------------------------------------
export const TRACKING_MODES = ['unit', 'lot'] as const;
export const ITEM_ROLES = ['normal', 'pack'] as const;
export const ITEM_STATUSES = [
  'draft',
  'wishlist',
  'preordered',
  'owned',
  'sold',
  'traded',
  'given_away',
  'lost',
  'disposed',
] as const;
/** Statuses that count as "in the collection" for totals and insurance. */
export const HELD_STATUSES = ['owned'] as const;
/**
 * Statuses of an item that has left the collection. The one list for status changes, mounts,
 * pack costs and the JMRI export, so a new status can't be missed in one of them (TS-8).
 */
export const GONE_STATUSES = [
  'sold',
  'traded',
  'given_away',
  'lost',
  'disposed',
] as const satisfies readonly ItemStatus[];
export const DRAFT_SOURCES = ['quick_add', 'mcp', 'import'] as const;
export const ACQUISITION_TYPES = ['purchase', 'gift', 'trade', 'inherited', 'built', 'found', 'unknown'] as const;
export const COST_STATUSES = ['paid', 'gift', 'free', 'unknown', 'estimated'] as const;
export const CAPACITY_UNITS = ['cuft', 'gal', 'lb', 'tons'] as const;
export const DCC_STATUSES = ['dc_only', 'dcc_ready', 'dcc_installed', 'dcc_sound'] as const;
export const DECODER_INSTALLS = ['factory', 'drop_in', 'hardwired'] as const;
export const BUILD_STATES = ['unbuilt', 'in_progress', 'built', 'installed'] as const;
export const CONSTRUCTIONS = ['kit', 'built_up', 'scratchbuilt', 'kitbash'] as const;
export const PARTS_COMPLETENESS = ['complete', 'incomplete', 'unknown'] as const;
export const ITEM_EVENT_KINDS = ['status', 'eta'] as const;
export const MODIFICATION_KINDS = [
  'weathering',
  'repaint',
  'reletter',
  'renumber',
  'custom_load',
  'coupler_swap',
  'wheel_swap',
  'truck_swap',
  'dcc_install',
  'sound_install',
  'lighting',
  'detailing',
  'kitbash',
  'repair',
  'maintenance',
  'other',
] as const;
export const PERFORMERS = ['self', 'member', 'third_party'] as const;
export const TRACK_BUCKETS = ['sealed', 'used_pack', 'loose', 'on_layout'] as const;
export const TRACK_FLAGS = ['none', 'for_sale', 'set_aside'] as const;
export const MOVEMENT_REASONS = [
  'purchase',
  'open_pack',
  'install',
  'remove',
  'sell',
  'flag',
  'unflag',
  'damage',
  'count_correction',
  'import',
] as const;

/** Condition is stored as 1–10 (collector C-scale steps). Display is a setting. */
export const CONDITION_MIN = 1;
export const CONDITION_MAX = 10;
export const CONDITION_SCALES = ['plain', 'collector'] as const;

// --- Money --------------------------------------------------------------
export const ORDER_DIRECTIONS = ['purchase', 'sale'] as const;
/** draft: made by Claude (MCP) from a receipt, waiting for approval (decided 2026-11-27). */
export const ORDER_STATUSES = ['open', 'partially_received', 'complete', 'cancelled', 'draft'] as const;
export const ALLOCATION_METHODS = ['even', 'by_price'] as const;
export const ORDER_LINE_KINDS = ['item', 'parts', 'expense'] as const;
export const PAYMENT_KINDS = ['deposit', 'payment', 'balance', 'refund', 'adjustment'] as const;
export const VALUATION_KINDS = ['replacement', 'actual_cash', 'market', 'appraisal'] as const;
export const VALUATION_BASES = ['total', 'per_pack', 'per_piece'] as const;
export const VALUATION_SOURCES = ['manual', 'msrp', 'retailer_price', 'sold_listing', 'appraisal'] as const;
export const FX_SOURCES = ['manual', 'import'] as const;

// --- Files --------------------------------------------------------------
export const ATTACHMENT_TAGS = ['photo', 'invoice', 'manual', 'appraisal', 'other'] as const;

// --- Integrations -------------------------------------------------------
export const EXTERNAL_SYSTEMS = ['jmri_roster', 'jmri_ops_car', 'jmri_ops_engine', 'community'] as const;
export const IMPORT_SOURCE_KINDS = ['xlsx', 'csv', 'jmri_roster', 'jmri_ops', 'archive'] as const;
export const IMPORT_STATUSES = ['previewed', 'applied', 'undone', 'failed'] as const;
export const IMPORT_ROW_ACTIONS = ['created', 'updated'] as const;
export const ACTOR_KINDS = ['user', 'token', 'import', 'system'] as const;
export const AUDIT_ACTIONS = ['create', 'update', 'delete', 'restore', 'merge', 'status_change'] as const;

export type Category = (typeof CATEGORIES)[number];
export type ItemStatus = (typeof ITEM_STATUSES)[number];
export type DatePrecision = (typeof DATE_PRECISIONS)[number];
export type TrackBucket = (typeof TRACK_BUCKETS)[number];
export type TrackFlag = (typeof TRACK_FLAGS)[number];
export type ReferenceListKey = (typeof REFERENCE_LIST_KEYS)[number];
export type TokenScope = (typeof TOKEN_SCOPES)[number];
