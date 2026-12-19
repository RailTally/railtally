// Collection settings (roadmap 1.23). Values live in the `settings` table as key → JSON;
// every known key is declared here with its type and default, so nothing else invents keys.
// Collection basics (name, base currency, units, timezone) live on `collections` itself.

import type { Db } from '@railtally/db';
import { collections, orders, settings } from '@railtally/db/schema';
import { CATEGORIES, REGION_KEYS, type RegionKey, UNIT_SYSTEMS } from '@railtally/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from './audit.ts';
import { type Context, checkReferenceLinks, checkVersion, id } from './common.ts';
import { CoreError } from './errors.ts';
import { msg } from './messages.ts';
import { currencyCode, parseInput, requiredText } from './validation.ts';

export const SETTING_DEFS = {
  /** How condition 1–10 is shown: plain words or the collectors' C-scale. */
  'display.condition_scale': { schema: z.enum(['plain', 'collector']), default: 'plain' },
  /** Track non-inventory spend (expense lines, spend totals). */
  'spend_tracking.enabled': { schema: z.boolean(), default: false },
  /** Scale pre-filled on new items. */
  'items.default_scale_id': { schema: id.nullable(), default: null },
  /** Scales you model. Empty = all. Lists hide makers and lines that only make other scales. */
  'scales.mine': { schema: z.array(id).max(50), default: [] as string[] },
  /**
   * Regions you model. Empty = all. Road name and prototype model dropdowns only offer entries
   * from these regions (plus any with no country); lists, search and imports still see everything.
   */
  'regions.mine': {
    schema: z.array(z.enum(REGION_KEYS as [RegionKey, ...RegionKey[]])).max(REGION_KEYS.length),
    default: [] as string[],
  },
  /** Categories left out of the sidebar (their items still exist and show under All items). */
  'display.hidden_categories': { schema: z.array(z.enum(CATEGORIES)).max(CATEGORIES.length), default: [] as string[] },
  /**
   * How dates typed as text in a spreadsheet are read (L2 review C3; maintainer, 2026-11-30):
   * month/day/year (US), day/month/year (UK and most of the world), or auto: the web app
   * follows the browser's language and region. Excel's own date cells are never affected.
   */
  'import.date_order': { schema: z.enum(['auto', 'mdy', 'dmy']), default: 'auto' },
  /** Which value an insurance export reports by default. */
  'insurance.default_value_kind': { schema: z.enum(['replacement', 'actual_cash', 'both']), default: 'replacement' },
} as const;

export type SettingKey = keyof typeof SETTING_DEFS;
export type Settings = { -readonly [K in SettingKey]: z.infer<(typeof SETTING_DEFS)[K]['schema']> };

const SettingsPatch = z.strictObject(
  Object.fromEntries(Object.entries(SETTING_DEFS).map(([k, d]) => [k, d.schema.optional()])) as {
    [K in SettingKey]: z.ZodOptional<(typeof SETTING_DEFS)[K]['schema']>;
  },
);

export function getSettings(db: Db, collectionId: string): Settings {
  const out = Object.fromEntries(Object.entries(SETTING_DEFS).map(([k, d]) => [k, d.default])) as Settings;
  for (const row of db.select().from(settings).where(eq(settings.collectionId, collectionId)).all()) {
    const def = SETTING_DEFS[row.key as SettingKey];
    if (!def) continue; // internal keys (seed.version…) aren't user settings
    const parsed = def.schema.safeParse(row.value);
    if (parsed.success) (out as Record<string, unknown>)[row.key] = parsed.data;
  }
  return out;
}

export function updateSettings(db: Db, ctx: Context, input: unknown): Settings {
  const patch = parseInput(SettingsPatch, input) as Partial<Settings>;
  if (patch['items.default_scale_id']) {
    checkReferenceLinks(db, ctx.collectionId, { 'items.default_scale_id': 'scale' }, patch);
  }
  for (const scaleId of patch['scales.mine'] ?? []) {
    checkReferenceLinks(db, ctx.collectionId, { 'scales.mine': 'scale' }, { 'scales.mine': scaleId });
  }
  const before = getSettings(db, ctx.collectionId);

  // The default scale must be one of "My scales" (when any are picked), and with exactly
  // one scale picked it is the default.
  if (patch['scales.mine'] !== undefined || patch['items.default_scale_id'] !== undefined) {
    const mine = [...new Set(patch['scales.mine'] ?? before['scales.mine'])];
    const wanted =
      patch['items.default_scale_id'] !== undefined
        ? patch['items.default_scale_id']
        : before['items.default_scale_id'];
    let next = wanted;
    if (mine.length === 1) next = mine[0] ?? null;
    else if (mine.length > 1 && wanted && !mine.includes(wanted)) {
      if (patch['items.default_scale_id']) {
        throw new CoreError('validation_failed', msg('settings.defaultScaleHasOne'), {
          fields: { 'items.default_scale_id': ['not in My scales'] },
        });
      }
      next = null; // it was dropped from My scales
    }
    if (next !== before['items.default_scale_id'] || patch['items.default_scale_id'] !== undefined) {
      patch['items.default_scale_id'] = next;
    }
  }

  db.transaction((tx) => {
    const changes: Record<string, [unknown, unknown]> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      const k = key as SettingKey;
      const stored = Array.isArray(value) ? [...new Set(value as string[])] : value;
      if (JSON.stringify(before[k]) === JSON.stringify(stored)) continue;
      changes[k] = [before[k], stored];
      const existing = tx
        .select({ id: settings.id })
        .from(settings)
        .where(and(eq(settings.collectionId, ctx.collectionId), eq(settings.key, k)))
        .get();
      // Clearing a setting (null) removes the row, which brings back the default.
      if (stored === null) {
        if (existing) tx.delete(settings).where(eq(settings.id, existing.id)).run();
      } else if (existing) tx.update(settings).set({ value: stored }).where(eq(settings.id, existing.id)).run();
      else tx.insert(settings).values({ collectionId: ctx.collectionId, key: k, value: stored }).run();
    }
    if (Object.keys(changes).length > 0) {
      writeAudit(tx as unknown as Db, {
        collectionId: ctx.collectionId,
        actor: ctx.actor,
        action: 'update',
        targetType: 'settings',
        targetId: ctx.collectionId,
        changes,
      });
    }
  });
  return getSettings(db, ctx.collectionId);
}

// --- Install-wide settings (collection_id null) ------------------------------------------

export const ArchiveSchedule = z.strictObject({
  /** off, or how often a scheduled archive is written. */
  mode: z.enum(['off', 'daily', 'weekly', 'monthly', 'custom']),
  /** For mode "custom": every N days. */
  everyDays: z.number().int().min(1).max(365),
  /** Local time of day to run, HH:MM (server's timezone). */
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM'),
  /** How many scheduled archives to keep; older ones are deleted. */
  keep: z.number().int().min(1).max(365),
  /** Folder for archives; null = <data folder>/archives. */
  folder: z.string().min(1).max(500).nullable(),
});
export type ArchiveScheduleValue = z.infer<typeof ArchiveSchedule>;

/** One single sign-on provider set up from Settings → Admin → Sign-in (data-model §13 2026-12-10). */
export const StoredSso = z.strictObject({
  /** Shown on the sign-in button. */
  name: z.string().trim().min(1).max(60),
  issuer: z.url().max(500),
  clientId: z.string().trim().min(1).max(300),
  /** "" for a public client (tokenAuth "none"). Never sent back to the browser. */
  clientSecret: z.string().max(2000),
  scopes: z.string().trim().min(1).max(300),
  tokenAuth: z.enum(['client_secret_basic', 'client_secret_post', 'none']),
  /** Offered on the sign-in page. Only allowed once `tested` matches these exact details. */
  enabled: z.boolean(),
  /** Hash of the details that last passed Test sign-in; null = not tested since they changed. */
  tested: z.string().max(100).nullable(),
});
export type StoredSsoValue = z.infer<typeof StoredSso>;

export const SignInSettings = z.strictObject({
  /** Password sign-in on. */
  password: z.boolean(),
  /** Days a sign-in lasts. */
  sessionDays: z.number().int().min(1).max(365),
  sso: StoredSso.nullable(),
});
export type SignInSettingsValue = z.infer<typeof SignInSettings>;

const INSTALL_DEFS = {
  /**
   * Sign-in methods chosen on the Sign-in screen. Ignored where environment variables set them
   * (RAILTALLY_AUTH_MODES / RAILTALLY_OIDC_* / RAILTALLY_SESSION_DAYS win; §13 2026-12-10).
   */
  signin: {
    schema: SignInSettings,
    default: { password: true, sessionDays: 30, sso: null } as SignInSettingsValue,
  },
  'archive.schedule': {
    schema: ArchiveSchedule,
    default: { mode: 'daily', everyDays: 1, time: '03:00', keep: 7, folder: null } as ArchiveScheduleValue,
  },
  /** When the last scheduled archive ran (epoch ms). Written by the server, not by people. */
  'archive.last_run': { schema: z.number().int().nonnegative(), default: 0 },
  /**
   * The last scheduled archive that failed, shown on Settings → Backups until one succeeds
   * (pre-beta review 2026-12-10). Written by the server, not by people.
   */
  'archive.last_failure': {
    schema: z.object({ at: z.number().int().nonnegative(), message: z.string().max(500) }).nullable(),
    default: null as { at: number; message: string } | null,
  },
  /** Allow looking road names up on Wikidata. Sends the typed name out, so off until an admin opts in. */
  'lookup.online': { schema: z.boolean(), default: false },
  /** Allow looking products up in the community catalog. Sends the typed text out, so off until an admin opts in. */
  'catalog.lookup': { schema: z.boolean(), default: false },
  /**
   * Allow anyone who can edit a collection (not viewers) to send products to the community catalog (docs/community-catalog.md
   * §6.2). Needs `catalog.lookup` too. Publishes outside the install, so off until an admin opts in.
   */
  'catalog.submit': { schema: z.boolean(), default: false },
  /**
   * The install's submit key, made on the first send (the only identifier ever sent to the
   * catalog), and the display name the reviewer sees. Never shown on a screen, sent anywhere but
   * the catalog, or written to a log. Written by the server, not by people.
   */
  'catalog.submitter': {
    schema: z
      .strictObject({
        key: z.string().regex(/^rtk_[A-Za-z0-9_-]{20,100}$/),
        displayName: z.string().min(1).max(60),
        /** Set when the key was made and nothing has been sent with it yet: a first send tried again may still change its choices. */
        firstSend: z.literal(true).optional(),
      })
      .nullable(),
    default: null as { key: string; displayName: string; firstSend?: true } | null,
  },
  /**
   * The community catalog's barcode prefix rules (the maintainer, 2026-12-16; barcode-guess.ts),
   * as last fetched: refreshed when a scan or Show mode needs them and the copy is over a week old,
   * only while `catalog.lookup` is on. `failedAt`: the last refresh that failed, so a catalog that
   * is down isn't asked again for an hour. Written by the server, not by people.
   */
  'catalog.barcode_prefixes': {
    schema: z
      .strictObject({
        fetchedAt: z.number().int().nonnegative(),
        failedAt: z.number().int().nonnegative().nullable(),
        rules: z.array(z.unknown()).max(5000),
      })
      .nullable(),
    default: null as { fetchedAt: number; failedAt: number | null; rules: unknown[] } | null,
  },
  /**
   * Check GitHub once a day for a newer RailTally release (5.8b). Only reveals that an install
   * exists at this address, but still off until an admin opts in. Never updates anything.
   */
  'update.check': { schema: z.boolean(), default: false },
  /**
   * Open without signing in, as this account (user id; null = everyone signs in). Desktop app:
   * only in the app's own window. Other installs: every browser that reaches the server under its
   * own address. A real sign-in still wins (data-model §13 2026-12-10, the maintainer's choice).
   */
  'signin.open_as': {
    schema: z
      .strictObject({
        userId: z.string().min(1).max(64),
        /**
         * Where it was turned on: the desktop app's window or a server. Ignored on the other kind
         * of install, so a desktop backup restored onto a server doesn't open it to the network.
         */
        scope: z.enum(['app', 'network']),
      })
      .nullable(),
    default: null as { userId: string; scope: 'app' | 'network' } | null,
  },
  /**
   * Desktop app only: also serve RailTally to phones and other computers on the home network
   * (roadmap 5.2), on its own port (kept, so bookmarks on the phone keep working). Ignored on
   * any other install. Devices on the network always sign in (data-model §13 2026-12-10).
   */
  'desktop.network': {
    schema: z.strictObject({
      enabled: z.boolean(),
      /** The plain port: the phone setup page. */
      port: z.number().int().min(1025).max(65535).nullable(),
      /** The HTTPS port: RailTally itself (step 2). Missing in settings saved before it. */
      securePort: z.number().int().min(1025).max(65535).nullable().default(null),
      /** Also serve the Tailscale name with Tailscale's certificate (step 3). */
      tailscale: z.boolean().default(false),
    }),
    default: { enabled: false, port: null, securePort: null, tailscale: false } as {
      enabled: boolean;
      port: number | null;
      securePort: number | null;
      tailscale: boolean;
    },
  },
  /**
   * Which rules the stored order splits (alloc_* columns) follow. 1 = the old single choice for
   * every extra; 2 = shipping evenly (or by price), tax, fees and discount by price; 3 = shipping
   * also skips lines that ship later (§13 2026-12-18). Written by `applyOrderSplitRules` at
   * startup once every order is re-split.
   */
  'orders.split_rules': { schema: z.number().int().min(1), default: 1 },
  /** The newest release the last check found, and when it last asked. Written by the server. */
  'update.latest': {
    schema: z.object({
      version: z.string().nullable(),
      url: z.string().nullable(),
      checkedAt: z.number().int().nonnegative(),
    }),
    default: { version: null, url: null, checkedAt: 0 } as {
      version: string | null;
      url: string | null;
      checkedAt: number;
    },
  },
} as const;

export type InstallSettingKey = keyof typeof INSTALL_DEFS;
type InstallValue<K extends InstallSettingKey> = z.infer<(typeof INSTALL_DEFS)[K]['schema']>;

export function getInstallSetting<K extends InstallSettingKey>(db: Db, key: K): InstallValue<K> {
  const row = db
    .select({ value: settings.value })
    .from(settings)
    .where(and(isNull(settings.collectionId), eq(settings.key, key)))
    .get();
  const parsed = INSTALL_DEFS[key].schema.safeParse(row?.value);
  return (parsed.success ? parsed.data : INSTALL_DEFS[key].default) as InstallValue<K>;
}

export function setInstallSetting<K extends InstallSettingKey>(db: Db, key: K, value: unknown): InstallValue<K> {
  const parsed = parseInput(INSTALL_DEFS[key].schema, value) as InstallValue<K>;
  const existing = db
    .select({ id: settings.id })
    .from(settings)
    .where(and(isNull(settings.collectionId), eq(settings.key, key)))
    .get();
  // The value column can't hold null: a setting whose default is null goes back to it instead.
  if (parsed === null && INSTALL_DEFS[key].default === null) {
    if (existing) db.delete(settings).where(eq(settings.id, existing.id)).run();
    return parsed;
  }
  if (existing) db.update(settings).set({ value: parsed }).where(eq(settings.id, existing.id)).run();
  else db.insert(settings).values({ collectionId: null, key, value: parsed }).run();
  return parsed;
}

/** When the next scheduled archive is due after `lastRun` (epoch ms), or null when off. */
export function nextArchiveDue(schedule: ArchiveScheduleValue, lastRun: number, now = Date.now()): number | null {
  if (schedule.mode === 'off') return null;
  const days = { daily: 1, weekly: 7, monthly: 30, custom: schedule.everyDays }[schedule.mode];
  const [h, m] = schedule.time.split(':').map(Number) as [number, number];
  if (!lastRun) {
    // Never run: due at today's time (already past = due straight away).
    const today = new Date(now);
    today.setHours(h, m, 0, 0);
    return today.getTime();
  }
  const next = new Date(lastRun);
  next.setDate(next.getDate() + days);
  next.setHours(h, m, 0, 0);
  return next.getTime();
}

// --- The collection itself ------------------------------------------------------------

export type CollectionRow = typeof collections.$inferSelect;

const UpdateCollection = z
  .strictObject({
    version: z.number().int().positive(),
    name: requiredText(120),
    baseCurrency: currencyCode,
    units: z.enum(UNIT_SYSTEMS),
    timezone: z.string().min(1).max(64),
  })
  .partial()
  .required({ version: true });

export function getCollection(db: Db, collectionId: string): CollectionRow {
  const row = db.select().from(collections).where(eq(collections.id, collectionId)).get();
  if (!row || row.deletedAt !== null) throw new CoreError('not_found', msg('settings.suchCollection'));
  return row;
}

/** Renames the collection or changes its currency, units or timezone. */
export function updateCollection(db: Db, ctx: Context, input: unknown): CollectionRow {
  const { version, ...patch } = parseInput(UpdateCollection, input);
  const before = getCollection(db, ctx.collectionId);
  checkVersion(before.version, version);
  if (patch.timezone !== undefined && !validTimezone(patch.timezone)) {
    throw new CoreError('validation_failed', msg('settings.unknownTimezone'), {
      fields: { timezone: ['unknown timezone'] },
    });
  }
  if (patch.baseCurrency !== undefined && patch.baseCurrency !== before.baseCurrency) {
    // Order exchange rates are "base per foreign unit"; changing the base would silently
    // reinterpret every one of them. Orders in the trash count too: restoring one later would
    // bring back a rate for the old base (L2 review B8).
    const hasOrders = db.select({ id: orders.id }).from(orders).where(eq(orders.collectionId, ctx.collectionId)).get();
    if (hasOrders) {
      throw new CoreError('validation_failed', msg('settings.baseCurrencyTChange'), {
        fields: { baseCurrency: ['collection has orders'] },
      });
    }
  }
  return db.transaction((tx) => {
    const after = tx
      .update(collections)
      .set({ ...patch, version: before.version + 1, updatedAt: Date.now() })
      .where(eq(collections.id, ctx.collectionId))
      .returning()
      .get();
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of Object.keys(patch)) {
      const k = key as keyof CollectionRow;
      if (before[k] !== after[k]) changes[key] = [before[k], after[k]];
    }
    writeAudit(tx as unknown as Db, {
      collectionId: ctx.collectionId,
      actor: ctx.actor,
      action: 'update',
      targetType: 'collections',
      targetId: ctx.collectionId,
      changes,
    });
    return after;
  });
}

function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
