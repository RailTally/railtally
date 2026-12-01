// Matching JMRI roster entries to RailTally items (roadmap 4.4, decided 2026-11-27; OperationsPro
// cars and engines use the same rules, 4.3):
//   1. A stored link (external_refs: system jmri_roster, this profile, the roster ID) wins;
//      then the "RailTally" key/value pair the export writes (the item ID), so a loco renamed
//      in JMRI still finds its item.
//   2. Otherwise road + number: the entry's road name resolved like any typed road name
//      (name, alias, reporting mark, merges) and its number compared with normalizeRoadNumber
//      (leading zeros count). Several items with that road + number? The DCC address picks one
//      if exactly one has it.
//   3. Anything less certain is "ambiguous" with the candidates listed, never guessed: same
//      number but the road doesn't agree or can't be read, several items left, two entries
//      wanting the same item, or an item linked to a roster ID that isn't in this file (the
//      entry was probably renamed in JMRI; picking it moves the link).
//   4. No candidates at all: "new".
// Only locomotives count, owned or preordered (a roster lists physical locos), not deleted,
// and not linked to another entry that is in the same file.

import type { Db } from '@railtally/db';
import { externalRefs, itemLocomotive, items } from '@railtally/db/schema';
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { normalizeName, normalizeRoadNumber } from '../normalize.ts';
import { resolveReference } from '../reference/service.ts';

/** What matching needs from a roster entry (the importers package reads the rest). */
export interface JmriMatchInput {
  id: string;
  roadName: string | null;
  roadNumber: string | null;
  dccAddress: number | null;
  /** JMRI key/value pairs; "RailTally" holds the item ID when RailTally exported the entry. */
  attributes?: Record<string, string>;
}

export type JmriMatch =
  | { kind: 'linked'; itemId: string }
  | { kind: 'matched'; itemId: string; by: 'road_number' | 'road_number_address' }
  | {
      kind: 'ambiguous';
      candidates: string[];
      reason: 'several_items' | 'road_differs' | 'road_unknown' | 'claimed_twice' | 'linked_elsewhere';
    }
  | { kind: 'new' };

export interface JmriMatchResult {
  entryId: string;
  /** The RailTally road name the entry's road resolves to, if any (for new items too). */
  roadNameId: string | null;
  match: JmriMatch;
}

const MATCH_STATUSES = ['owned', 'preordered'] as const;

/** Which JMRI list is being matched: its link system and the item category it holds. */
export interface JmriMatchScope {
  system: 'jmri_roster' | 'jmri_ops_car' | 'jmri_ops_engine';
  category: 'locomotive' | 'rolling_stock';
}

const ROSTER: JmriMatchScope = { system: 'jmri_roster', category: 'locomotive' };

export function matchJmriRoster(
  db: Db,
  collectionId: string,
  profile: string,
  entries: readonly JmriMatchInput[],
): JmriMatchResult[] {
  return matchJmriEntries(db, collectionId, ROSTER, profile, entries);
}

/**
 * The same rules for any JMRI list: DecoderPro roster entries (locos) and OperationsPro cars
 * (rolling stock) and engines (locos). Ops files carry no DCC address, so their ties stay
 * ambiguous.
 */
export function matchJmriEntries(
  db: Db,
  collectionId: string,
  scope: JmriMatchScope,
  profile: string,
  entries: readonly JmriMatchInput[],
): JmriMatchResult[] {
  const refs = db
    .select({ externalId: externalRefs.externalId, itemId: externalRefs.targetId })
    .from(externalRefs)
    .where(
      and(
        eq(externalRefs.collectionId, collectionId),
        eq(externalRefs.system, scope.system),
        eq(externalRefs.profile, profile),
        eq(externalRefs.targetType, 'item'),
      ),
    )
    .all();

  const locos = db
    .select({
      id: items.id,
      deletedAt: items.deletedAt,
      status: items.status,
      category: items.category,
      roadNameId: items.currentRoadNameId,
      mark: items.currentReportingMark,
      numberNorm: items.currentRoadNumberNorm,
      shortAddress: itemLocomotive.shortAddress,
      longAddress: itemLocomotive.longAddress,
    })
    .from(items)
    .leftJoin(itemLocomotive, eq(itemLocomotive.itemId, items.id))
    .where(
      and(
        eq(items.collectionId, collectionId),
        eq(items.category, scope.category),
        // Packs and sets aren't locos themselves; the locos inside them are.
        ne(items.role, 'pack'),
        isNull(items.deletedAt),
      ),
    )
    .all();
  const liveIds = new Set(locos.map((l) => l.id));

  // A link to an item that's gone (deleted) doesn't count.
  const linkedBy = new Map<string, string>(); // roster ID -> item
  const claimedBy = new Map<string, string>(); // item -> roster ID
  for (const r of refs) {
    if (!liveIds.has(r.itemId)) continue;
    linkedBy.set(r.externalId, r.itemId);
    claimedBy.set(r.itemId, r.externalId);
  }
  const inFile = new Set(entries.map((e) => e.id));

  const pool = locos.filter((l) => {
    const owner = claimedBy.get(l.id);
    return (MATCH_STATUSES as readonly string[]).includes(l.status) && !(owner && inFile.has(owner)) && l.numberNorm;
  });
  const roadCache = new Map<string, string | null>();
  const roadOf = (name: string | null) => {
    if (!name) return null;
    if (!roadCache.has(name)) roadCache.set(name, resolveReference(db, collectionId, 'road_name', name)?.id ?? null);
    return roadCache.get(name) ?? null;
  };

  /** Entries linked only by the RailTally ID written into them (not a stored link). */
  const byTag = new Set<string>();
  const results: JmriMatchResult[] = entries.map((e) => {
    const roadNameId = roadOf(e.roadName);
    const linked = linkedBy.get(e.id);
    if (linked) return { entryId: e.id, roadNameId, match: { kind: 'linked', itemId: linked } };
    const tagged = e.attributes?.RailTally;
    const taggedOwner = tagged ? claimedBy.get(tagged) : undefined;
    if (tagged && liveIds.has(tagged) && !(taggedOwner && inFile.has(taggedOwner))) {
      byTag.add(e.id);
      return { entryId: e.id, roadNameId, match: { kind: 'linked', itemId: tagged } };
    }

    const number = normalizeRoadNumber(e.roadNumber);
    if (!number) return { entryId: e.id, roadNameId, match: { kind: 'new' } };
    const sameNumber = pool.filter((l) => l.numberNorm === number);
    if (!sameNumber.length) return { entryId: e.id, roadNameId, match: { kind: 'new' } };

    const roadText = normalizeName(e.roadName);
    const sameRoad = sameNumber.filter(
      (l) => (roadNameId && l.roadNameId === roadNameId) || (roadText && normalizeName(l.mark) === roadText),
    );
    if (!sameRoad.length) {
      return {
        entryId: e.id,
        roadNameId,
        match: {
          kind: 'ambiguous',
          candidates: sameNumber.map((l) => l.id),
          reason: roadNameId || roadText ? 'road_differs' : 'road_unknown',
        },
      };
    }
    if (sameRoad.length === 1 && sameRoad[0]) {
      return { entryId: e.id, roadNameId, match: { kind: 'matched', itemId: sameRoad[0].id, by: 'road_number' } };
    }
    const byAddress =
      e.dccAddress === null
        ? []
        : sameRoad.filter((l) => l.longAddress === e.dccAddress || l.shortAddress === e.dccAddress);
    if (byAddress.length === 1 && byAddress[0]) {
      return {
        entryId: e.id,
        roadNameId,
        match: { kind: 'matched', itemId: byAddress[0].id, by: 'road_number_address' },
      };
    }
    return {
      entryId: e.id,
      roadNameId,
      match: { kind: 'ambiguous', candidates: sameRoad.map((l) => l.id), reason: 'several_items' },
    };
  });

  // An item linked to a roster ID missing from this file: probably renamed in JMRI. Ask.
  for (const r of results) {
    if (r.match.kind === 'matched' && claimedBy.has(r.match.itemId)) {
      r.match = { kind: 'ambiguous', candidates: [r.match.itemId], reason: 'linked_elsewhere' };
    }
  }
  // Two entries wanting the same item: neither gets it without the person choosing. That
  // includes two entries carrying the same RailTally ID (a copied file in JMRI), which used to
  // fail the whole preview (L2 review D2).
  const wanted = new Map<string, number>();
  const contested = (r: JmriMatchResult) =>
    r.match.kind === 'matched' || (r.match.kind === 'linked' && byTag.has(r.entryId));
  for (const r of results) {
    if (contested(r) && 'itemId' in r.match) wanted.set(r.match.itemId, (wanted.get(r.match.itemId) ?? 0) + 1);
  }
  for (const r of results) {
    if (contested(r) && 'itemId' in r.match && (wanted.get(r.match.itemId) ?? 0) > 1) {
      r.match = { kind: 'ambiguous', candidates: [r.match.itemId], reason: 'claimed_twice' };
    }
  }
  return results;
}

/** Items a set of match results points at, for showing names next to them. */
export function jmriMatchItemIds(results: readonly JmriMatchResult[]): string[] {
  const ids = new Set<string>();
  for (const r of results) {
    if (r.match.kind === 'linked' || r.match.kind === 'matched') ids.add(r.match.itemId);
    if (r.match.kind === 'ambiguous') for (const c of r.match.candidates) ids.add(c);
  }
  return [...ids];
}

/** Narrows a list of item ids to those that exist in the collection (for callers checking input). */
export function existingItemIds(db: Db, collectionId: string, ids: readonly string[]): Set<string> {
  if (!ids.length) return new Set();
  return new Set(
    db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.collectionId, collectionId), inArray(items.id, [...ids]), isNull(items.deletedAt)))
      .all()
      .map((r) => r.id),
  );
}
