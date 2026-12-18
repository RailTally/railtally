// Suggesting corrections to the community catalog from a product copied from it (docs/community-
// catalog.md §6.2 "Suggesting a correction", D4 S5, 2026-12-12). S3's `suggestedCorrections` finds
// the catalog facts the person changed; this narrows them to what can go as a correction now, and
// builds the `update` the catalog takes. Nothing here calls the network. Browser-safe.
//
// Rules:
//  - Only the facts the catalog corrects this way (`CORRECTABLE_FIELDS`, the catalog's
//    UPDATE_FIELDS): release, price, barcodes and contents aren't.
//  - Never a fact left blank by the privacy filter (a road name kept private would otherwise
//    clear the catalog's): those stay out of the offer and out of the update.
//  - None while one is waiting for review; after a refusal, a field only once its value differs
//    from what was sent.

import type { Db } from '@railtally/db';
import { z } from 'zod';
import { CoreError } from '../errors.ts';
import { msg } from '../messages.ts';
import { parseInput, text } from '../validation.ts';
import { type CatalogFacts, type FactField, factValue, KEY_FIELDS, type KeyField, sameFact } from './catalog-facts.ts';
import { type SentRecord, type SuggestedCorrection, suggestedCorrections } from './catalog-send.ts';
import { marksAsRoads, productFacts, productRow } from './product-facts.ts';

/** The facts a correction may change (the catalog's UPDATE_FIELDS). */
export const CORRECTABLE_FIELDS = [
  'category',
  'manufacturerKey',
  'catalogNumber',
  'name',
  'productLineKey',
  'scaleKey',
  'roadNameKey',
  'carTypeKey',
  'prototypeModelKey',
  'trackSystemKey',
  'roadNumber',
  'reportingMark',
  'paintScheme',
  'piecesPerPack',
  'isKit',
  'attributes',
] as const satisfies readonly FactField[];

const correctable = (f: FactField) => (CORRECTABLE_FIELDS as readonly string[]).includes(f);

/** What the item page offers as Suggest this correction now (see the rules above). */
export function correctionsOffered(
  db: Db,
  collectionId: string,
  productId: string,
  opts: { includeDismissed?: boolean } = {},
): SuggestedCorrection[] {
  const p = productRow(db, collectionId, productId);
  if (p.source !== 'community' || p.deletedAt !== null || !p.communityId) return [];
  if (p.catalogSendState === 'submitted') return [];
  const { withheld } = productFacts(db, collectionId, p);
  const rejected = p.catalogSendState === 'rejected' ? (p.catalogSent as SentRecord | null) : null;
  const sent = rejected && marksAsRoads(db, collectionId, p, rejected);
  const facts = productFacts(db, collectionId, p).facts;
  return suggestedCorrections(db, collectionId, productId, opts).filter(
    (s) => correctable(s.field) && !withheld.includes(s.field) && !(sent && sameFact(sent, facts, s.field)),
  );
}

/** One correction as the catalog takes it (`kind: 'update'`, §7.1). */
export interface CorrectionItem {
  kind: 'update';
  ref: string;
  productId: string;
  baseRevision: number;
  changes: Partial<Record<FactField, unknown>>;
  unlisted: { field: KeyField; text: string }[];
  sourceNote: string | null;
}

export interface BuiltCorrection {
  batch: { items: CorrectionItem[] };
  refs: Record<string, string>;
  /** Kept as `catalog_sent`: the catalog's facts with the corrected ones as sent. */
  sent: Record<string, SentRecord>;
  withheld: Record<string, FactField[]>;
}

const CorrectionInput = z.strictObject({
  fields: z.array(z.string().max(40)).min(1).max(CORRECTABLE_FIELDS.length),
  sourceNote: text(500).nullable().optional(),
});

/** The correction for the fields picked (each one of `correctionsOffered`). */
export function buildCorrection(db: Db, collectionId: string, productId: string, input: unknown): BuiltCorrection {
  const { fields, sourceNote } = parseInput(CorrectionInput, input);
  const p = productRow(db, collectionId, productId);
  const offered = new Map(correctionsOffered(db, collectionId, productId).map((s) => [s.field, s]));
  const picked = [...new Set(fields)];
  if (picked.length === 0 || picked.some((f) => !offered.has(f as FactField)) || !p.communityRevision) {
    throw new CoreError('validation_failed', msg('catalogCorrect.notOffered'), { fields: { fields: ['not offered'] } });
  }
  const { facts, withheld } = productFacts(db, collectionId, p);
  const catalog = p.communityFacts as unknown as CatalogFacts;
  const changes: Partial<Record<FactField, unknown>> = {};
  const unlisted: { field: KeyField; text: string }[] = [];
  const sent: Record<string, unknown> = { ...catalog, unlisted: { ...catalog.unlisted } };
  for (const field of picked as FactField[]) {
    const value = factValue(facts, field);
    const asText = (facts.unlisted as Record<string, string | undefined>)[field];
    if ((KEY_FIELDS as readonly string[]).includes(field) && asText !== undefined) {
      // A list entry the catalog doesn't know goes as text, for the maintainer to add (§4).
      unlisted.push({ field: field as KeyField, text: asText });
      (sent.unlisted as Record<string, string>)[field] = asText;
      sent[field] = null;
    } else {
      changes[field] = value;
      sent[field] = value;
      delete (sent.unlisted as Record<string, string>)[field];
    }
  }
  return {
    batch: {
      items: [
        {
          kind: 'update',
          ref: 'p1',
          productId: p.communityId as string,
          baseRevision: p.communityRevision,
          changes,
          unlisted,
          sourceNote: sourceNote ?? null,
        },
      ],
    },
    refs: { p1: productId },
    sent: { [productId]: { ...(sent as unknown as CatalogFacts), contents: [] } },
    withheld: withheld.length > 0 ? { [productId]: withheld } : {},
  };
}
