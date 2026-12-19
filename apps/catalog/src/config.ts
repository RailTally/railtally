// Catalog service settings, from environment variables (apps/catalog/README.md).

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { proxyMatcher } from './proxies.ts';

const flag = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const Env = z.object({
  CATALOG_DATA_DIR: z.string().min(1).default('./catalog-data'),
  CATALOG_HOST: z.string().min(1).default('127.0.0.1'),
  CATALOG_PORT: z.coerce.number().int().min(0).max(65535).default(8091),
  /** The public address, for links on the home page. */
  CATALOG_PUBLIC_URL: z.url().default('https://catalog.railtally.app'),
  /**
   * The reverse proxy's address(es), comma-separated (IPs or address/prefix). Only requests from
   * these may name the visitor in X-Forwarded-For (Codex review #23).
   */
  CATALOG_TRUSTED_PROXIES: z.string().optional(),
  /** Old setting (trusted any peer). Now refused unless CATALOG_TRUSTED_PROXIES is set. */
  CATALOG_TRUST_PROXY: flag,
  /** Search requests per visitor address per minute. */
  CATALOG_RATE_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(60),
  /** Hour of day (UTC) for the nightly export and backup. */
  CATALOG_NIGHTLY_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(3),
  CATALOG_SEED_DIR: z.string().min(1).optional(),
  /** New photos are refused once the photos folder holds this many gigabytes (§6.9). */
  CATALOG_PHOTOS_MAX_GB: z.coerce.number().min(0.1).max(10_000).default(10),
});

export interface CatalogConfig {
  dataDir: string;
  dbPath: string;
  exportsDir: string;
  backupsDir: string;
  photosDir: string;
  maxPhotoStoreBytes: number;
  host: string;
  port: number;
  publicUrl: string;
  /** Addresses allowed to send X-Forwarded-For; empty = nobody. */
  trustedProxies: string[];
  ratePerMinute: number;
  nightlyHourUtc: number;
  seedDir: string;
}

/** `seed-data/` at the repository root. */
export const BUNDLED_SEED_DIR = fileURLToPath(new URL('../../../seed-data/', import.meta.url));

export function loadCatalogConfig(env: NodeJS.ProcessEnv = process.env): CatalogConfig {
  const e = Env.parse(env);
  const trustedProxies = (e.CATALOG_TRUSTED_PROXIES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (e.CATALOG_TRUST_PROXY && trustedProxies.length === 0)
    throw new Error(
      "CATALOG_TRUST_PROXY is no longer enough: set CATALOG_TRUSTED_PROXIES to the reverse proxy's address (see apps/catalog/README.md).",
    );
  proxyMatcher(trustedProxies); // refuses a bad entry at startup
  const dataDir = resolve(e.CATALOG_DATA_DIR);
  return {
    dataDir,
    dbPath: resolve(dataDir, 'catalog.sqlite'),
    exportsDir: resolve(dataDir, 'exports'),
    backupsDir: resolve(dataDir, 'backups'),
    photosDir: resolve(dataDir, 'photos'),
    maxPhotoStoreBytes: Math.round(e.CATALOG_PHOTOS_MAX_GB * 1024 * 1024 * 1024),
    host: e.CATALOG_HOST,
    port: e.CATALOG_PORT,
    publicUrl: e.CATALOG_PUBLIC_URL.replace(/\/$/, ''),
    trustedProxies,
    ratePerMinute: e.CATALOG_RATE_PER_MINUTE,
    nightlyHourUtc: e.CATALOG_NIGHTLY_HOUR_UTC,
    seedDir: e.CATALOG_SEED_DIR ? resolve(e.CATALOG_SEED_DIR) : BUNDLED_SEED_DIR,
  };
}
