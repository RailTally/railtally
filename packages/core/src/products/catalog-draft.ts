// The community catalog behind Claude's drafts (MCP, the maintainer 2026-12-13). When catalog lookups are
// on, a draft item Claude makes can lean on a catalog product: one Claude picked with
// lookup_catalog, or the single one that matches the typed maker + catalog number. Nothing here
// calls the network: the server asks the catalog and passes its answers in.
//
// Claude never creates products (rule 11, Codex review #11 of 2026-12-08): a catalog product the
// collection already copied is reused as the draft's product; otherwise the catalog's facts only
// fill what Claude left blank, and a note says which catalog product it is, so the person links
// it with Find in the community catalog when they approve the draft.
// Browser-safe: no Node imports.

import type { Db } from '@railtally/db';
import { normalizeCatalogNumber, normalizeRoadNumber } from '../normalize.ts';
import { listReference, resolveReference } from '../reference/service.ts';
import { type CatalogProduct, findCommunityProduct } from './community.ts';

/** What a draft is typed from (the fields the catalog can fill). */
export interface TypedDraftFields {
  category?: CatalogProduct['category'] | null;
  name?: string | null;
  maker?: string | null;
  catalogNumber?: string | null;
  roadName?: string | null;
  roadNumber?: string | null;
}

/** The collection's name for a catalog key (`mfr:kato` → "Kato"), when its list has that entry. */
export function collectionNameForKey(
  db: Db,
  collectionId: string,
  kind: 'manufacturer' | 'road_name' | 'scale',
  key: string | null,
): string | null {
  if (!key) return null;
  return listReference(db, collectionId, kind, { includeHidden: true }).find((r) => r.globalKey === key)?.name ?? null;
}

/**
 * The maker's catalog key for a typed maker name, when the collection's entry for it came from
 * the shared lists (only those carry a key the catalog knows).
 */
export function makerKeyFor(db: Db, collectionId: string, maker: string | null | undefined): string | null {
  return resolveReference(db, collectionId, 'manufacturer', maker)?.globalKey ?? null;
}

/**
 * The one catalog product that matches what was typed: same maker (by its catalog key) and the
 * same catalog number, and the same road number when one was typed. Null when none or several
 * match (several road numbers under one catalog number and none typed): then nothing is guessed.
 */
export function pickCatalogMatch(
  makerKey: string,
  typed: { catalogNumber: string; roadNumber?: string | null; category?: string | null },
  found: readonly CatalogProduct[],
): CatalogProduct | null {
  const cat = normalizeCatalogNumber(typed.catalogNumber);
  if (!cat) return null;
  let hits = found.filter((p) => p.manufacturerKey === makerKey && normalizeCatalogNumber(p.catalogNumber) === cat);
  // A typed category leaves out the catalog's other kinds of thing (Antigravity review T2).
  if (typed.category) hits = hits.filter((p) => p.category === typed.category);
  const road = normalizeRoadNumber(typed.roadNumber);
  if (road) hits = hits.filter((p) => normalizeRoadNumber(p.roadNumber) === road);
  return hits.length === 1 ? (hits[0] ?? null) : null;
}

export interface CatalogDraftPlan {
  /** The collection's copy of the catalog product, reused as the draft's product. */
  productId: string | null;
  /** What was typed, with blanks filled from the catalog (typed values win). */
  fields: TypedDraftFields;
  /** Set when there's no copy yet: the catalog product to link when approving. */
  linkLater: { id: string; maker: string; catalogNumber: string; name: string } | null;
}

/** How a draft uses a catalog product (see the top of this file). */
export function planCatalogDraft(
  db: Db,
  collectionId: string,
  typed: TypedDraftFields,
  product: CatalogProduct,
): CatalogDraftPlan {
  const maker = collectionNameForKey(db, collectionId, 'manufacturer', product.manufacturerKey);
  const road = collectionNameForKey(db, collectionId, 'road_name', product.roadNameKey) ?? product.reportingMark;
  const blank = (v: string | null | undefined) => !v?.trim();
  const productId = findCommunityProduct(db, collectionId, product.id);
  const fields: TypedDraftFields = {
    ...typed,
    category: typed.category ?? product.category,
    // With the collection's copy, the item shows that product's name (the person's own, maybe
    // changed): only a name Claude typed goes on the item (Antigravity review T1).
    name: blank(typed.name) ? (productId ? null : product.name) : typed.name,
    maker: blank(typed.maker) ? maker : typed.maker,
    catalogNumber: blank(typed.catalogNumber) ? product.catalogNumber : typed.catalogNumber,
    roadName: blank(typed.roadName) ? road : typed.roadName,
    roadNumber: blank(typed.roadNumber) ? product.roadNumber : typed.roadNumber,
  };
  return {
    productId,
    fields,
    linkLater: productId
      ? null
      : {
          id: product.id,
          maker: maker ?? product.manufacturerKey.replace(/^mfr:/, ''),
          catalogNumber: product.catalogNumber,
          name: product.name,
        },
  };
}
