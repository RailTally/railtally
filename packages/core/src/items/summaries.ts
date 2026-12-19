// Item rows ready for a list screen: the item plus the names a person reads (product,
// maker, catalog number, scale, road, location), resolved in a handful of queries rather
// than one per row.

import type { Db } from '@railtally/db';
import {
  itemEquipment,
  locations,
  manufacturers,
  members,
  orderLines,
  orders,
  products,
  referenceValues,
  roadNames,
  scales,
} from '@railtally/db/schema';
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { primaryPhotos } from '../files/service.ts';
import { itemCost } from '../orders/cost.ts';
import { itemBalancesForOrders, listOrderSummaries } from '../orders/service.ts';
import { type EtaTiming, etaTiming } from './eta.ts';
import { type OpenEtaSuggestion, openEtaSuggestions } from './eta-suggestions.ts';
import { slipCounts } from './preorders.ts';
import { type ItemListOptions, type ItemRow, listItems } from './service.ts';
import { currentValues } from './valuations.ts';

export interface ItemSummary {
  id: string;
  category: ItemRow['category'];
  status: ItemRow['status'];
  role: ItemRow['role'];
  trackingMode: ItemRow['trackingMode'];
  partOfItemId: string | null;
  /** The item's own name, else its product's name. */
  displayName: string | null;
  productId: string | null;
  productName: string | null;
  /**
   * Rolling stock and locomotives with a car type: "Boxcar · 50' boxcar" (type · sub-type) or
   * "Gondola". The items list shows it instead of the model text (decided 2026-11-27).
   */
  carType: string | null;
  /** The item's own prototype model, else its product's ("EMD GP38-2"); a locomotive's first list column. */
  prototypeModel: string | null;
  manufacturerName: string | null;
  catalogNumber: string | null;
  scaleName: string | null;
  roadName: string | null;
  reportingMark: string | null;
  /** The mark as lettered on this item when it differs from the road name's own. */
  letteredMark: string | null;
  roadNumber: string | null;
  locationName: string | null;
  /** Club collections: who owns it (null = the collection). */
  ownerMemberId: string | null;
  ownerName: string | null;
  conditionGrade: number | null;
  forSale: boolean;
  /** For sale (FS1): the asking price and the public sale note, null when not for sale. */
  askingPriceMinor: number | null;
  askingCurrency: string | null;
  saleNote: string | null;
  /**
   * The For sale tab only (`forSale` list option): what it cost you and its latest value, so
   * you can price against them. Never printed on a sale sheet.
   */
  pricing: ItemPricing | null;
  /** Preorders: expected delivery and how often it was pushed back. */
  etaOn: string | null;
  etaPrecision: ItemRow['etaPrecision'];
  slipCount: number;
  /** Wishlist: the most you'll pay, and priority (1 = highest). */
  wishlistMaxPriceMinor: number | null;
  wishlistCurrency: string | null;
  wishlistPriority: number | null;
  /** Price kept on the item (no order), and the date bought. */
  pricePaidMinor: number | null;
  pricePaidCurrency: string | null;
  acquiredOn: string | null;
  /** The live purchase order the item is on, if any. */
  purchase: {
    orderId: string;
    retailerName: string | null;
    orderNumber: string | null;
    currency: string;
    /** The whole order's balance due (shared by every item on it). */
    orderBalanceDueMinor: number;
    /** What is still owed on this item: its own price share minus its own deposits (orders lineBalances). */
    itemBalanceDueMinor: number;
  } | null;
  /** Attachment id of the primary photo, if any. */
  primaryPhotoId: string | null;
  /** Preorders: upcoming, due (inside its expected period) or late (period over). */
  etaTiming: EtaTiming | null;
  /** Preorders: a new expected date Claude suggested, waiting for Accept or Dismiss. */
  etaSuggestion: OpenEtaSuggestion | null;
  createdAt: number;
  updatedAt: number;
}

export interface ItemPricing {
  /** The item's cost in the collection's base currency (null when not known). */
  costMinor: number | null;
  costCurrency: string;
  /** The latest value of any kind, in its own currency. */
  valueMinor: number | null;
  valueCurrency: string | null;
}

function names<T extends { id: string }>(rows: T[]): Map<string, T> {
  return new Map(rows.map((r) => [r.id, r]));
}

export function listItemSummaries(db: Db, collectionId: string, opts: ItemListOptions = {}): ItemSummary[] {
  const rows = summarizeItems(db, collectionId, listItems(db, collectionId, opts));
  return opts.forSale ? withPricing(db, collectionId, rows) : rows;
}

/** Fills each summary's `pricing`: its cost and latest value (For sale tab, printed lists with prices). */
export function withPricing(db: Db, collectionId: string, rows: ItemSummary[]): ItemSummary[] {
  const values = currentValues(
    db,
    collectionId,
    rows.map((r) => r.id),
  );
  return rows.map((r) => {
    const cost = itemCost(db, collectionId, r.id);
    const latest = Object.values(values.get(r.id) ?? {}).sort((a, b) =>
      a.asOfOn === b.asOfOn ? a.createdAt - b.createdAt : a.asOfOn < b.asOfOn ? -1 : 1,
    );
    const value = latest.at(-1);
    return {
      ...r,
      pricing: {
        costMinor: cost.totalMinor,
        costCurrency: cost.currency,
        valueMinor: value?.amountMinor ?? null,
        valueCurrency: value?.currency ?? null,
      },
    };
  });
}

/** Summaries for rows already read (in the same order). */
export function summarizeItems(db: Db, collectionId: string, rows: ItemRow[]): ItemSummary[] {
  const ids = (pick: (r: ItemRow) => string | null) => [...new Set(rows.map(pick).filter((x): x is string => !!x))];

  const productIds = ids((r) => r.productId);
  const prods = names(
    productIds.length
      ? db
          .select({
            id: products.id,
            name: products.name,
            manufacturerId: products.manufacturerId,
            catalogNumber: products.catalogNumberRaw,
            scaleId: products.scaleId,
            prototypeModelId: products.prototypeModelId,
          })
          .from(products)
          .where(inArray(products.id, productIds))
          .all()
      : [],
  );
  const makerIds = [...new Set([...prods.values()].map((p) => p.manufacturerId).filter((x): x is string => !!x))];
  const makers = names(
    makerIds.length
      ? db
          .select({ id: manufacturers.id, name: manufacturers.name })
          .from(manufacturers)
          .where(inArray(manufacturers.id, makerIds))
          .all()
      : [],
  );
  const scaleIds = [...new Set([...prods.values()].map((p) => p.scaleId).filter((x): x is string => !!x))];
  const scaleRows = names(
    scaleIds.length
      ? db.select({ id: scales.id, name: scales.name }).from(scales).where(inArray(scales.id, scaleIds)).all()
      : [],
  );
  const roadIds = ids((r) => r.currentRoadNameId);
  const roads = names(
    roadIds.length
      ? db
          .select({ id: roadNames.id, name: roadNames.name, mark: roadNames.reportingMark })
          .from(roadNames)
          .where(inArray(roadNames.id, roadIds))
          .all()
      : [],
  );
  const locationIds = ids((r) => r.locationId);
  const locs = names(
    locationIds.length
      ? db
          .select({ id: locations.id, name: locations.name })
          .from(locations)
          .where(inArray(locations.id, locationIds))
          .all()
      : [],
  );

  const ownerIds = ids((r) => r.ownerMemberId);
  const owners = names(
    ownerIds.length
      ? db.select({ id: members.id, name: members.name }).from(members).where(inArray(members.id, ownerIds)).all()
      : [],
  );

  const rowIds = rows.map((r) => r.id);
  const slips = slipCounts(db, collectionId, rowIds);
  // Purchase orders: which order each item is on, then those orders' balances in one pass.
  const lineRows = rowIds.length
    ? db
        .select({ itemId: orderLines.itemId, orderId: orderLines.orderId, status: orders.status })
        .from(orderLines)
        .innerJoin(orders, eq(orders.id, orderLines.orderId))
        .where(
          and(
            eq(orderLines.collectionId, collectionId),
            inArray(orderLines.itemId, rowIds),
            eq(orders.direction, 'purchase'),
            isNull(orders.deletedAt),
            ne(orders.status, 'cancelled'),
          ),
        )
        .all()
    : [];
  // As getItemPurchase: the live order, else a draft one; never a cancelled one (Antigravity
  // review of item 7). Later entries win in a Map, so drafts go first.
  const byDraftFirst = [...lineRows].sort((a, b) => Number(b.status === 'draft') - Number(a.status === 'draft'));
  const orderOf = new Map(byDraftFirst.map((l) => [l.itemId as string, l.orderId]));
  // Exactly the orders these items are on: the newest 1000 missed older ones (L2 review C1).
  const orderInfo = new Map(
    listOrderSummaries(db, collectionId, { direction: 'purchase', ids: [...new Set(orderOf.values())] }).map((o) => [
      o.id,
      o,
    ]),
  );
  const itemOwed = itemBalancesForOrders(db, collectionId, [...orderInfo.keys()]);

  // Car type per item, with the main type in front of a sub-type.
  const equipmentRows = rowIds.length
    ? db
        .select({
          itemId: itemEquipment.itemId,
          carTypeId: itemEquipment.carTypeId,
          prototypeModelId: itemEquipment.prototypeModelId,
        })
        .from(itemEquipment)
        .where(inArray(itemEquipment.itemId, rowIds))
        .all()
    : [];
  const carTypeIds = equipmentRows.filter((r): r is typeof r & { carTypeId: string } => !!r.carTypeId);
  const typeRows = new Map<string, { name: string; parentId: string | null }>();
  const loadTypes = (ids: string[]) => {
    const want = [...new Set(ids)].filter((id) => !typeRows.has(id));
    if (want.length === 0) return;
    for (const r of db
      .select({ id: referenceValues.id, name: referenceValues.name, parentId: referenceValues.parentId })
      .from(referenceValues)
      .where(inArray(referenceValues.id, want))
      .all())
      typeRows.set(r.id, { name: r.name, parentId: r.parentId });
  };
  // Prototype model per item: its own, else the product's (a locomotive's GP38-2).
  const itemProto = new Map(equipmentRows.map((r) => [r.itemId, r.prototypeModelId] as const));
  const protoIdOf = (itemId: string, productId: string | null): string | null =>
    itemProto.get(itemId) ?? (productId ? prods.get(productId)?.prototypeModelId : null) ?? null;
  const protoIds = rows.map((r) => protoIdOf(r.id, r.productId)).filter((x): x is string => !!x);
  loadTypes([...carTypeIds.map((r) => r.carTypeId), ...protoIds]);
  loadTypes([...typeRows.values()].map((t) => t.parentId).filter((x): x is string => !!x));
  const carTypeOf = new Map(
    carTypeIds.map((r) => {
      const t = typeRows.get(r.carTypeId);
      const parent = t?.parentId ? typeRows.get(t.parentId) : undefined;
      return [r.itemId, t ? (parent ? `${parent.name} · ${t.name}` : t.name) : null] as const;
    }),
  );

  const photos = primaryPhotos(
    db,
    collectionId,
    rows.map((r) => r.id),
  );

  const preorderIds = rows.filter((r) => r.status === 'preordered').map((r) => r.id);
  const suggestions = openEtaSuggestions(db, collectionId, preorderIds);
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  return rows.map((r) => {
    const p = r.productId ? prods.get(r.productId) : undefined;
    const road = r.currentRoadNameId ? roads.get(r.currentRoadNameId) : undefined;
    return {
      id: r.id,
      category: r.category,
      status: r.status,
      role: r.role,
      trackingMode: r.trackingMode,
      partOfItemId: r.partOfItemId,
      displayName: r.name ?? p?.name ?? null,
      productId: r.productId,
      productName: p?.name ?? null,
      carType: carTypeOf.get(r.id) ?? null,
      prototypeModel: typeRows.get(protoIdOf(r.id, r.productId) ?? '')?.name ?? null,
      manufacturerName: p?.manufacturerId ? (makers.get(p.manufacturerId)?.name ?? null) : null,
      catalogNumber: p?.catalogNumber ?? null,
      scaleName: p?.scaleId ? (scaleRows.get(p.scaleId)?.name ?? null) : null,
      roadName: road?.name ?? null,
      // The mark as lettered on this item wins over the road name's own.
      reportingMark: r.currentReportingMark ?? road?.mark ?? null,
      letteredMark: r.currentReportingMark,
      roadNumber: r.currentRoadNumber,
      locationName: r.locationId ? (locs.get(r.locationId)?.name ?? null) : null,
      ownerMemberId: r.ownerMemberId,
      ownerName: r.ownerMemberId ? (owners.get(r.ownerMemberId)?.name ?? null) : null,
      conditionGrade: r.conditionGrade,
      forSale: r.forSale,
      askingPriceMinor: r.forSale ? r.askingPriceMinor : null,
      askingCurrency: r.forSale ? r.askingCurrency : null,
      saleNote: r.forSale ? r.saleNote : null,
      pricing: null,
      etaOn: r.etaOn,
      etaPrecision: r.etaPrecision,
      slipCount: slips.get(r.id) ?? 0,
      wishlistMaxPriceMinor: r.wishlistMaxPriceMinor,
      wishlistCurrency: r.wishlistCurrency,
      wishlistPriority: r.wishlistPriority,
      pricePaidMinor: r.pricePaidMinor,
      pricePaidCurrency: r.pricePaidCurrency,
      acquiredOn: r.acquiredOn,
      purchase: (() => {
        const o = orderInfo.get(orderOf.get(r.id) ?? '');
        return o
          ? {
              orderId: o.id,
              retailerName: o.retailerName,
              orderNumber: o.orderNumber,
              currency: o.currency,
              orderBalanceDueMinor: o.balanceDueMinor,
              itemBalanceDueMinor: itemOwed.get(r.id) ?? 0,
            }
          : null;
      })(),
      primaryPhotoId: photos.get(r.id) ?? null,
      etaTiming: r.status === 'preordered' ? etaTiming(r.etaOn, r.etaPrecision, today) : null,
      etaSuggestion: suggestions.get(r.id) ?? null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  });
}
