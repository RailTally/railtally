import { join, resolve } from 'node:path';
import { z } from 'zod';

/** Thrown for problems the person running RailTally must fix. The message is shown as-is. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

const flag = z
  .enum(['0', '1', 'true', 'false'])
  .transform((v) => v === '1' || v === 'true')
  .default(false);

const EnvSchema = z.object({
  /** Folder for the database, attachments and backups. Must be on local disk. */
  RAILTALLY_DATA_DIR: z.string().min(1).default('./data'),
  /** Where pre-migration and scheduled backups go. Defaults to <data>/backups. May be a network share. */
  RAILTALLY_BACKUP_DIR: z.string().min(1).optional(),
  /** Interface to listen on. 127.0.0.1 keeps it private to this machine; the Docker image sets 0.0.0.0. */
  RAILTALLY_HOST: z.string().min(1).default('127.0.0.1'),
  RAILTALLY_PORT: z.coerce.number().int().min(0).max(65535).default(8080),
  /** Skip the network-share / cloud-folder safety check. Only if you know your storage handles SQLite locking. */
  RAILTALLY_ALLOW_UNSAFE_DB_LOCATION: flag,
});

export interface Config {
  dataDir: string;
  dbPath: string;
  attachmentsDir: string;
  backupDir: string;
  host: string;
  port: number;
  allowUnsafeDbLocation: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  const dataDir = resolve(e.RAILTALLY_DATA_DIR);
  return {
    dataDir,
    dbPath: join(dataDir, 'railtally.sqlite'),
    attachmentsDir: join(dataDir, 'attachments'),
    backupDir: resolve(e.RAILTALLY_BACKUP_DIR ?? join(dataDir, 'backups')),
    host: e.RAILTALLY_HOST,
    port: e.RAILTALLY_PORT,
    allowUnsafeDbLocation: e.RAILTALLY_ALLOW_UNSAFE_DB_LOCATION,
  };
}
