// SQLite relies on file locking that network filesystems and sync clients get wrong.
// A database there works until two writes overlap, then corrupts. Refuse early instead.

import { execFileSync } from 'node:child_process';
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

// OneDrive's folder takes the organisation's name ("OneDrive - Contoso"), with an en dash in some
// languages; Synology, Box, MEGA, Tresorit, Proton and Adobe added after the pre-beta review.
const CLOUD_SYNC_FOLDER =
  /^(dropbox|onedrive|onedrive\s*[-–—]\s*.+|google ?drive|my drive|icloud ?drive|mobile documents|nextcloud|owncloud|pcloud ?drive|synology ?drive|box|box sync|mega|megasync|mega downloads|tresorit|proton ?drive|creative cloud files)$/i;

export interface LocationInput {
  path: string;
  platform: NodeJS.Platform;
  /** statfs f_type, when known (Linux). */
  fsType?: number;
  /** Windows drive letters mapped to network shares ("Z" → "\\\\nas\\share"), when known. */
  mappedDrives?: ReadonlyMap<string, string>;
}

/**
 * The drive letters mapped to network shares for this Windows user, from `net use` (its column
 * words are translated, but a letter followed by a \\server path isn't). Empty if it can't tell.
 */
export function mappedNetworkDrives(): Map<string, string> {
  const drives = new Map<string, string>();
  if (process.platform !== 'win32') return drives;
  try {
    const out = execFileSync('net', ['use'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    for (const m of out.matchAll(/(?:^|\s)([A-Za-z]):\s+(\\\\\S+)/gm))
      drives.set((m[1] as string).toUpperCase(), m[2] as string);
  } catch {
    // No net command, or it failed: nothing known.
  }
  return drives;
}

/** Pure decision: returns why a location is unsafe, or null if it looks fine. */
export function unsafeLocationReason({ path, platform, fsType, mappedDrives }: LocationInput): string | null {
  if (/^(\\\\|\/\/)/.test(path)) return 'it is a network share (UNC path)';
  const letter = platform === 'win32' ? /^([A-Za-z]):/.exec(path)?.[1]?.toUpperCase() : undefined;
  const share = letter ? mappedDrives?.get(letter) : undefined;
  if (share) return `it is on a mapped network drive (${letter}: is ${share})`;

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
  // The path alone first, so no folder is made on a share or in a sync folder (pre-beta review).
  const mappedDrives = mappedNetworkDrives();
  const byPath = unsafeLocationReason({ path: dir, platform: process.platform, mappedDrives });
  if (byPath) throw unsafe(dir, byPath);
  mkdirSync(dir, { recursive: true });
  let fsType: number | undefined;
  try {
    fsType = statfsSync(dir).type;
  } catch {
    fsType = undefined;
  }
  const reason = unsafeLocationReason({ path: dir, platform: process.platform, fsType });
  if (reason) throw unsafe(dir, reason);
}

function unsafe(dir: string, reason: string): UnsafeLocationError {
  return new UnsafeLocationError(
    `Refusing to use ${dir} for the database: ${reason}. SQLite can corrupt on network and cloud-synced storage. ` +
      'Put RAILTALLY_DATA_DIR on a local disk (backups may still go to a share via RAILTALLY_BACKUP_DIR), ' +
      'or set RAILTALLY_ALLOW_UNSAFE_DB_LOCATION=1 if you are sure.',
  );
}

export class UnsafeLocationError extends ConfigError {
  override name = 'UnsafeLocationError';
}
