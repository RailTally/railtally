// Online road name lookup (Wikidata), the parts that are rules rather than network calls:
// reading Wikidata's answer, finding the railroad in your list, and applying a chosen
// result. The server does the fetching (apps/server/src/wikidata.ts); this file stays
// browser-safe. The lookup is opt-in per install (install setting `lookup.online`).
//
// Applying a result (the "Use this" button):
// - the name becomes the official one, and what you had typed is kept as an other name,
//   so spreadsheets with your spelling still match it;
// - reporting mark, country and years are taken from the result where it has them;
// - the entry is linked to the seed (global_key road:wd-q…), so a later seed update never
//   adds the same railroad a second time;
// - "merged into" links are added when the successor is already in your list.

import type { Db } from '@railtally/db';
import { roadNameSuccessions } from '@railtally/db/schema';
import { and, eq } from 'drizzle-orm';
import { writeAudit } from '../audit.ts';
import type { Context } from '../common.ts';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { normalizeName } from '../normalize.ts';
import { kindDef } from './registry.ts';
import { col, getReference, type RefRow, resolveReference, updateReference } from './service.ts';

export interface RoadCandidate {
  qid: string;
  name: string;
  description: string | null;
  /** First one is the main mark. */
  marks: string[];
  /** Two-letter code for US/Canada/Mexico; null elsewhere. */
  country: string | null;
  fromYear: number | null;
  toYear: number | null;
  /** What it was merged into or replaced by. */
  successors: { qid: string; name: string }[];
}

/** The seed's key for a Wikidata railroad: road:wd-q23134064. */
export const wikidataKey = (qid: string) => `road:wd-${qid.toLowerCase()}`;

const COUNTRY_BY_QID: Record<string, string> = { Q30: 'US', Q16: 'CA', Q96: 'MX' };

// Just enough of Wikidata's wbgetentities answer to read what we need.
interface WdSnak {
  mainsnak?: { datavalue?: { value?: unknown } };
  rank?: string;
}
export interface WdEntity {
  id?: string;
  labels?: Record<string, { value?: string } | undefined>;
  descriptions?: Record<string, { value?: string } | undefined>;
  claims?: Record<string, WdSnak[] | undefined>;
}

// Wikidata is outside: a part that isn't the expected type is skipped, never trusted (TS-7).
const values = (e: WdEntity, prop: string): unknown[] => {
  const claims: unknown = e.claims?.[prop];
  return (Array.isArray(claims) ? (claims as unknown[]) : [])
    .filter((c): c is WdSnak => typeof c === 'object' && c !== null && (c as WdSnak).rank !== 'deprecated')
    .sort((a, z) => Number(z.rank === 'preferred') - Number(a.rank === 'preferred'))
    .map((c) => c.mainsnak?.datavalue?.value)
    .filter((v) => v !== undefined && v !== null);
};
const textOf = (v: unknown): string | null => (typeof v === 'string' ? v : null);

const itemIds = (e: WdEntity, ...props: string[]) =>
  props
    .flatMap((p) => values(e, p))
    .flatMap((v) => (typeof (v as { id?: unknown }).id === 'string' ? [(v as { id: string }).id] : []));

const year = (e: WdEntity, prop: string, pick: 'min' | 'max'): number | null => {
  const years = values(e, prop)
    .map((v) => /^([+-]\d+)-/.exec(String((v as { time?: unknown }).time ?? ''))?.[1])
    .filter((y): y is string => Boolean(y))
    .map(Number);
  if (!years.length) return null;
  return pick === 'min' ? Math.min(...years) : Math.max(...years);
};

/** Ids of the "replaced by"/"followed by" railroads, whose names need a second request. */
export function successorIds(entities: WdEntity[]): string[] {
  return [...new Set(entities.flatMap((e) => itemIds(e, 'P1366', 'P156')))];
}

/**
 * Turn Wikidata entities into lookup results. `names` gives English labels for the
 * successor ids (from a second request); unknown ones are left out.
 */
export function parseRoadCandidates(entities: WdEntity[], names: Record<string, string> = {}): RoadCandidate[] {
  const out: RoadCandidate[] = [];
  for (const e of entities) {
    const name = textOf(e.labels?.en?.value)?.trim();
    if (typeof e.id !== 'string' || !e.id || !name) continue;
    const marks = [
      ...new Set(
        values(e, 'P1471')
          .map((v) => String(v).trim().toUpperCase())
          .filter((m) => /^[A-Z]{1,4}X?$/.test(m)),
      ),
    ];
    out.push({
      qid: e.id,
      name,
      description: textOf(e.descriptions?.en?.value),
      marks,
      country:
        itemIds(e, 'P17')
          .map((q) => COUNTRY_BY_QID[q])
          .find(Boolean) ?? null,
      fromYear: year(e, 'P571', 'min'),
      toYear: year(e, 'P576', 'max'),
      successors: itemIds(e, 'P1366', 'P156').flatMap((q) => (names[q] ? [{ qid: q, name: names[q] }] : [])),
    });
  }
  return out;
}

/** The entry in your list that is this railroad, if any (by seed link, then name, then mark). */
export function findRoadInList(db: Db, collectionId: string, c: RoadCandidate): RefRow | null {
  const def = kindDef('road_name');
  const linked = db
    .select()
    .from(def.table)
    .where(and(eq(col(def, 'collectionId'), collectionId), eq(col(def, 'globalKey'), wikidataKey(c.qid))))
    .get() as RefRow | undefined;
  if (linked && linked.deletedAt === null && linked.mergedIntoId === null) return linked;
  const byName = resolveReference(db, collectionId, 'road_name', c.name);
  if (byName && byName.kind !== 'fictional') return byName;
  // A mark alone is only trusted when the name agrees too: old marks were reused.
  for (const m of c.marks) {
    const byMark = resolveReference(db, collectionId, 'road_name', m);
    if (byMark && byMark.kind !== 'fictional' && normalizeName(byMark.name) === normalizeName(c.name)) return byMark;
  }
  return null;
}

export interface RoadLookupResult {
  road: RefRow;
  /** Successors that were linked as mergers. */
  linked: string[];
  /** Successors not in your list (shown, not added). */
  notInList: string[];
}

export function applyRoadLookup(db: Db, ctx: Context, id: string, version: number, c: RoadCandidate): RoadLookupResult {
  return db.transaction((txRaw) => {
    const tx = txRaw as unknown as Db;
    const before = getReference(tx, ctx.collectionId, 'road_name', id);
    if (before.kind === 'fictional' || before.kind === 'fantasy') {
      throw new CoreError('validation_failed', msg('reference.madeUpFantasyRoad'));
    }
    const other = findRoadInList(tx, ctx.collectionId, c);
    if (other && other.id !== id) {
      throw new CoreError('name_taken', msg('reference.alreadyInList', { name: other.name }), {
        existingId: other.id,
      });
    }

    const patch: Record<string, unknown> = { version };
    if (normalizeName(c.name) !== normalizeName(before.name)) {
      patch.name = c.name;
      const aliases = before.aliases.filter((a) => normalizeName(a) !== normalizeName(c.name));
      if (!aliases.some((a) => normalizeName(a) === normalizeName(before.name))) aliases.push(before.name);
      patch.aliases = aliases;
    }
    if (c.marks[0]) patch.reportingMark = c.marks[0];
    if (c.country) patch.country = c.country;
    if (c.fromYear !== null) patch.activeFromYear = c.fromYear;
    if (c.toYear !== null) patch.activeToYear = c.toYear;
    let road = updateReference(tx, ctx, 'road_name', id, patch);

    // Link to the seed entry for this railroad, unless something else already holds the key.
    const def = kindDef('road_name');
    const key = wikidataKey(c.qid);
    const holder = tx
      .select({ id: col(def, 'id') })
      .from(def.table)
      .where(and(eq(col(def, 'collectionId'), ctx.collectionId), eq(col(def, 'globalKey'), key)))
      .get() as { id: string } | undefined;
    if (!road.globalKey && !holder) {
      tx.update(def.table)
        .set({ globalKey: key } as never)
        .where(eq(col(def, 'id'), id))
        .run();
      road = getReference(tx, ctx.collectionId, 'road_name', id);
    }

    const linked: string[] = [];
    const notInList: string[] = [];
    for (const s of c.successors) {
      const next = findRoadInList(tx, ctx.collectionId, {
        ...s,
        description: null,
        marks: [],
        country: null,
        fromYear: null,
        toYear: null,
        successors: [],
      });
      if (!next || next.id === id) {
        notInList.push(s.name);
        continue;
      }
      const added = tx
        .insert(roadNameSuccessions)
        .values({
          collectionId: ctx.collectionId,
          predecessorId: id,
          successorId: next.id,
          year: c.toYear,
          kind: 'merger',
        })
        .onConflictDoNothing()
        .returning({ id: roadNameSuccessions.id })
        .get();
      if (added) {
        writeAudit(tx, {
          collectionId: ctx.collectionId,
          actor: ctx.actor,
          action: 'create',
          targetType: 'road_name_succession',
          targetId: added.id,
          changes: {
            predecessorId: [null, id],
            successorId: [null, next.id],
            year: [null, c.toYear],
            // A source label (name + id), the same in every language.
            source: [null, `Wikidata ${s.qid}`], // i18n-ignore
          },
        });
      }
      linked.push(next.name);
    }
    return { road, linked, notInList };
  });
}
