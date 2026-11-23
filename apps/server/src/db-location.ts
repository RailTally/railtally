// SQLite relies on file locking that network filesystems and sync clients get wrong.
// A database there works until two writes overlap, then corrupts. Refuse early instead.

import { mkdirSync, statfsSync } from 'node:fs';
import { ConfigError } from './config.ts';

/** Linux filesystem magic numbers (statfs f_type) where SQLite locking is unreliable. */
const UNSAFE_FS_TYPES = new Map<number, string>([
  [0x6969, 'NFS'],
  [0x517b, 'SMB'],
  [0xff534d42, 'CIFS/SMB'],
  [0xfe534d42, 'SMB2/3'],
  [0x65735546, 'FUSE (sshfs, rclone, mergerfs…)'],
  [0x01021997, '9P (WSL /mnt drives, some Docker Desktop bind mounts)'],
]);

const CLOUD_SYNC_FOLDER =
  /^(dropbox|onedrive|onedrive - .+|google ?drive|my drive|icloud ?drive|mobile documents|nextcloud|owncloud|pcloud ?drive)$/i;

export interface LocationInput {
  path: string;
  platform: NodeJS.Platform;
  /** statfs f_type, when known (Linux). */
  fsType?: number;
}

/** Pure decision: returns why a location is unsafe, or null if it looks fine. */
export function unsafeLocationReason({ path, platform, fsType }: LocationInput): string | null {
  if (/^(\\\\|\/\/)/.test(path)) return 'it is a network share (UNC path)';

  const cloud = path.split(/[\\/]+/).find((segment) => CLOUD_SYNC_FOLDER.test(segment));
  if (cloud) return `it is inside a cloud-sync folder ("${cloud}")`;

  if (platform === 'linux' && fsType !== undefined) {
    const name = UNSAFE_FS_TYPES.get(fsType >>> 0);
    if (name) return `it is on a ${name} filesystem`;
  }
  return null;
}

/** Creates the data folder if needed and throws if it is somewhere SQLite can't be trusted. */
export function assertSafeDatabaseLocation(dir: string): void {
  mkdirSync(dir, { recursive: true });
  let fsType: number | undefined;
  try {
    fsType = statfsSync(dir).type;
  } catch {
    fsType = undefined;
  }
  const reason = unsafeLocationReason({ path: dir, platform: process.platform, fsType });
  if (reason) {
    throw new UnsafeLocationError(
      `Refusing to use ${dir} for the database: ${reason}. SQLite can corrupt on network and cloud-synced storage. ` +
        'Put RAILTALLY_DATA_DIR on a local disk (backups may still go to a share via RAILTALLY_BACKUP_DIR), ' +
        'or set RAILTALLY_ALLOW_UNSAFE_DB_LOCATION=1 if you are sure.',
    );
  }
}

export class UnsafeLocationError extends ConfigError {
  override name = 'UnsafeLocationError';
}
