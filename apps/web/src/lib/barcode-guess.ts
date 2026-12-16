// Guessing a maker from a box barcode nobody knows (the maintainer, 2026-12-16). The rules come
// from the community catalog through the server, already mapped onto this collection's own maker
// and scale entries (core prefix-rules.ts); Show mode keeps them in its offline copy. The matching
// itself is core's browser-safe barcode-guess.ts, so the phone guesses the same way the server does.

import { type BarcodePrefixRule, guessFromBarcode } from '@railtally/core/barcode-guess';

/** A rule as the server sends it for one collection (core CollectionPrefixRule). */
export interface CollectionPrefixRule extends BarcodePrefixRule {
  manufacturerId: string;
  manufacturerName: string;
  scaleId: string | null;
  scaleName: string | null;
}

export interface BarcodeGuess {
  manufacturerId: string;
  manufacturerName: string;
  scaleId: string | null;
  scaleName: string | null;
  productNumber: string | null;
}

/** The maker (and scale, product number) a code's prefix suggests; null when no rule matches. */
export function guessBarcode(code: string, rules: readonly CollectionPrefixRule[] | undefined): BarcodeGuess | null {
  if (!rules?.length) return null;
  const guess = guessFromBarcode(code, rules);
  if (!guess) return null;
  return {
    manufacturerId: guess.rule.manufacturerId,
    manufacturerName: guess.rule.manufacturerName,
    scaleId: guess.rule.scaleId,
    scaleName: guess.rule.scaleName,
    productNumber: guess.productNumber,
  };
}
