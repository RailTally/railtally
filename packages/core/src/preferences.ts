// A person's own preferences (decided 2026-11-27), stored per user in `user_preferences`, so
// they follow the account to every device and collection. Like collection settings, every
// key is declared here with its shape and default; unknown keys are refused.
//
// They are display choices, not collection data: they aren't audited and aren't part of a
// collection's history. Setting a key to null puts the default back (the row is removed).

import type { Db } from '@railtally/db';
import { userPreferences } from '@railtally/db/schema';
import { LANGUAGE_CODES } from '@railtally/shared';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { parseInput } from './validation.ts';

const columnKey = z.string().min(1).max(40);

export const PREFERENCE_DEFS = {
  /**
   * Items list column order per tab (`owned`, `preordered`, `wishlist`...), as column keys.
   * A tab missing here uses the default order; columns added later join at the end.
   */
  'items.column_order': {
    schema: z.record(columnKey, z.array(columnKey).max(30)).refine((r) => Object.keys(r).length <= 20, {
      message: 'too many tabs',
    }),
    default: {} as Record<string, string[]>,
  },
  /**
   * The language screens show in (a code from `LANGUAGES` in packages/shared). null = automatic:
   * the browser's language when RailTally has it, otherwise English. A stored language that is
   * later removed reads as automatic.
   */
  'display.language': {
    schema: z.enum(LANGUAGE_CODES).nullable(),
    default: null as (typeof LANGUAGE_CODES)[number] | null,
  },
} as const;

export type PreferenceKey = keyof typeof PREFERENCE_DEFS;
export type Preferences = { -readonly [K in PreferenceKey]: z.infer<(typeof PREFERENCE_DEFS)[K]['schema']> };

const PreferencesPatch = z.strictObject(
  Object.fromEntries(Object.entries(PREFERENCE_DEFS).map(([k, d]) => [k, d.schema.nullable().optional()])) as {
    [K in PreferenceKey]: z.ZodOptional<z.ZodNullable<(typeof PREFERENCE_DEFS)[K]['schema']>>;
  },
);

export function getPreferences(db: Db, userId: string): Preferences {
  const out = Object.fromEntries(Object.entries(PREFERENCE_DEFS).map(([k, d]) => [k, d.default])) as Preferences;
  for (const row of db.select().from(userPreferences).where(eq(userPreferences.userId, userId)).all()) {
    const def = PREFERENCE_DEFS[row.key as PreferenceKey];
    if (!def) continue;
    const parsed = def.schema.safeParse(row.value);
    if (parsed.success) (out as Record<string, unknown>)[row.key] = parsed.data;
  }
  return out;
}

/** Changes only the keys given; null resets a key to its default. */
export function updatePreferences(db: Db, userId: string, input: unknown): Preferences {
  const patch = parseInput(PreferencesPatch, input) as Partial<Record<PreferenceKey, unknown>>;
  db.transaction((tx) => {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      const where = and(eq(userPreferences.userId, userId), eq(userPreferences.key, key));
      if (value === null) {
        tx.delete(userPreferences).where(where).run();
        continue;
      }
      const existing = tx.select({ id: userPreferences.id }).from(userPreferences).where(where).get();
      if (existing) {
        tx.update(userPreferences)
          .set({ value, updatedAt: Date.now() })
          .where(eq(userPreferences.id, existing.id))
          .run();
      } else {
        tx.insert(userPreferences).values({ userId, key, value }).run();
      }
    }
  });
  return getPreferences(db, userId);
}
