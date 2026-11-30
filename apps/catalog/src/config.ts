// Catalog service settings, from environment variables (apps/catalog/README.md).

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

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
  /** Behind exactly one reverse proxy (Caddy): take the visitor's address from X-Forwarded-For. */
  CATALOG_TRUST_PROXY: flag,
  /** Search requests per visitor address per minute. */
  CATALOG_RATE_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(60),
  /** Hour of day (UTC) for the nightly export and backup. */
  CATALOG_NIGHTLY_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(3),
  CATALOG_SEED_DIR: z.string().min(1).optional(),
});

export interface CatalogConfig {
  dataDir: string;
  dbPath: string;
  exportsDir: string;
  backupsDir: string;
  host: string;
  port: number;
  publicUrl: string;
  trustProxy: boolean;
  ratePerMinute: number;
  nightlyHourUtc: number;
  seedDir: string;
}

/** `seed-data/` at the repository root. */
export const BUNDLED_SEED_DIR = fileURLToPath(new URL('../../../seed-data/', import.meta.url));

export function loadCatalogConfig(env: NodeJS.ProcessEnv = process.env): CatalogConfig {
  const e = Env.parse(env);
  const dataDir = resolve(e.CATALOG_DATA_DIR);
  return {
    dataDir,
    dbPath: resolve(dataDir, 'catalog.sqlite'),
    exportsDir: resolve(dataDir, 'exports'),
    backupsDir: resolve(dataDir, 'backups'),
    host: e.CATALOG_HOST,
    port: e.CATALOG_PORT,
    publicUrl: e.CATALOG_PUBLIC_URL.replace(/\/$/, ''),
    trustProxy: e.CATALOG_TRUST_PROXY,
    ratePerMinute: e.CATALOG_RATE_PER_MINUTE,
    nightlyHourUtc: e.CATALOG_NIGHTLY_HOUR_UTC,
    seedDir: e.CATALOG_SEED_DIR ? resolve(e.CATALOG_SEED_DIR) : BUNDLED_SEED_DIR,
  };
}
