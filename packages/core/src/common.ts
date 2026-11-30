// Small helpers shared by the entity services (products, items, …).

import type { Db } from '@railtally/db';
import { z } from 'zod';
import { CoreError } from './errors.ts';
import { msg } from './messages.ts';
import type { ReferenceKind } from './reference/registry.ts';
import { getReference } from './reference/service.ts';
import { currencyCode, moneyMinor } from './validation.ts';

/** Who is acting and in which collection. Passed to every core write function. */
export type { RefContext as Context } from './reference/service.ts';

/** An amount with its currency, as API input. */
export const money = z.strictObject({ amountMinor: moneyMinor, currency: currencyCode });
export type Money = z.infer<typeof money>;

export const id = z.string().min(1).max(100);

/** Throws if the row's version differs from what the caller last saw. */
export function checkVersion(current: number, expected: number): void {
  if (current !== expected) {
    throw new CoreError('version_conflict', msg('common.someoneElseChangedReload'), {
      currentVersion: current,
    });
  }
}

/**
 * Checks that each given reference id is a live (not deleted, not merged) entry of the
 * expected kind in this collection. Only checks fields present in `values`.
 */
export function checkReferenceLinks(
  db: Db,
  collectionId: string,
  links: Record<string, ReferenceKind>,
  values: Record<string, unknown>,
): void {
  for (const [field, kind] of Object.entries(links)) {
    const value = values[field];
    if (typeof value !== 'string') continue;
    let ok = false;
    try {
      const row = getReference(db, collectionId, kind, value);
      ok = row.deletedAt === null && row.mergedIntoId === null;
    } catch {
      ok = false;
    }
    if (!ok) {
      throw new CoreError('validation_failed', msg('common.notInCollection', { field, kind }), {
        fields: { [field]: [`unknown ${kind}`] },
      });
    }
  }
}

/** Splits `total` across `weights` in whole units; remainders go to the largest fractions. */
export function splitByWeights(total: number, weights: number[]): number[] {
  if (total < 0) return splitByWeights(-total, weights).map((x) => -x);
  const sum = weights.reduce((a, b) => a + b, 0);
  if (weights.length === 0) return [];
  if (sum <= 0)
    return splitByWeights(
      total,
      weights.map(() => 1),
    );
  const exact = weights.map((w) => (total * w) / sum);
  const out = exact.map((x) => Math.floor(x));
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i] = (out[i] ?? 0) + 1;
    left--;
  }
  return out;
}
