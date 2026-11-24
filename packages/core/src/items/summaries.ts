// Item rows ready for a list screen: the item plus the names a person reads (product,
// maker, catalog number, scale, road, location), resolved in a handful of queries rather
// than one per row.

import type { Db } from '@railtally/db';
import { locations, manufacturers, products, roadNames, scales } from '@railtally/db/schema';
import { inArray } from 'drizzle-orm';
import { primaryPhotos } from '../files/service.ts';
import { type ItemListOptions, type ItemRow, listItems } from './service.ts';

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
  manufacturerName: string | null;
  catalogNumber: string | null;
  scaleName: string | null;
  roadName: string | null;
  reportingMark: string | null;
  roadNumber: string | null;
  locationName: string | null;
  conditionGrade: number | null;
  forSale: boolean;
  /** Attachment id of the primary photo, if any. */
  primaryPhotoId: string | null;
  createdAt: number;
  updatedAt: number;
}

function names<T extends { id: string }>(rows: T[]): Map<string, T> {
  return new Map(rows.map((r) => [r.id, r]));
}

export function listItemSummaries(db: Db, collectionId: string, opts: ItemListOptions = {}): ItemSummary[] {
  const rows = listItems(db, collectionId, opts);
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

  const photos = primaryPhotos(
    db,
    collectionId,
    rows.map((r) => r.id),
  );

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
      manufacturerName: p?.manufacturerId ? (makers.get(p.manufacturerId)?.name ?? null) : null,
      catalogNumber: p?.catalogNumber ?? null,
      scaleName: p?.scaleId ? (scaleRows.get(p.scaleId)?.name ?? null) : null,
      roadName: road?.name ?? null,
      reportingMark: road?.mark ?? null,
      roadNumber: r.currentRoadNumber,
      locationName: r.locationId ? (locs.get(r.locationId)?.name ?? null) : null,
      conditionGrade: r.conditionGrade,
      forSale: r.forSale,
      primaryPhotoId: photos.get(r.id) ?? null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  });
}
