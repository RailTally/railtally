// Barcode prefix rules as one collection sees them (the maintainer, 2026-12-16): each rule from
// the community catalog (barcode-guess.ts) with the collection's own maker and scale entries for
// its seed keys, so a guess can fill a form. A rule whose maker the collection doesn't have
// (no entry with that global_key) is left out: a guess must name a maker the person can pick.

import type { Db } from '@railtally/db';
import { type BarcodeGuess, type BarcodePrefixRule, guessFromBarcode } from './barcode-guess.ts';
import { listReference } from './reference/service.ts';

export interface CollectionPrefixRule extends BarcodePrefixRule {
  manufacturerId: string;
  manufacturerName: string;
  /** The collection's scale when the rule names exactly one it has; else null. */
  scaleId: string | null;
  scaleName: string | null;
}

export function collectionPrefixRules(
  db: Db,
  collectionId: string,
  rules: readonly BarcodePrefixRule[],
): CollectionPrefixRule[] {
  if (rules.length === 0) return [];
  const byKey = (kind: 'manufacturer' | 'scale') =>
    new Map(
      listReference(db, collectionId, kind, { includeHidden: true })
        .filter((r) => r.globalKey)
        .map((r) => [r.globalKey as string, { id: r.id, name: r.name }]),
    );
  const makers = byKey('manufacturer');
  const scales = byKey('scale');
  const out: CollectionPrefixRule[] = [];
  for (const rule of rules) {
    const maker = makers.get(rule.manufacturerKey);
    if (!maker) continue;
    const scale = rule.scaleKeys.length === 1 ? scales.get(rule.scaleKeys[0] as string) : undefined;
    out.push({
      ...rule,
      manufacturerId: maker.id,
      manufacturerName: maker.name,
      scaleId: scale?.id ?? null,
      scaleName: scale?.name ?? null,
    });
  }
  return out;
}

export interface CollectionGuess extends BarcodeGuess {
  manufacturerId: string;
  manufacturerName: string;
  scaleId: string | null;
  scaleName: string | null;
}

/** The guess for a code among a collection's rules, with its list entries; null when none matches. */
export function guessForCollection(code: string, rules: readonly CollectionPrefixRule[]): CollectionGuess | null {
  const guess = guessFromBarcode(code, rules);
  if (!guess) return null;
  const { rule, ...rest } = guess;
  return {
    ...rest,
    manufacturerId: rule.manufacturerId,
    manufacturerName: rule.manufacturerName,
    scaleId: rule.scaleId,
    scaleName: rule.scaleName,
  };
}
