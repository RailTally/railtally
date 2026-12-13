// SQLite relies on file locking that network filesystems and sync clients get wrong.
// A database there works until two writes overlap, then corrupts. Refuse early instead.

import { existsSync, mkdirSync, realpathSync, statfsSync } from 'node:fs';
import { dirname } from 'node:path';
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
// languages; Synology, Box Sync, MEGAsync, Tresorit, Proton and Adobe added after the pre-beta review
// (not plain "Box" or "MEGA": ordinary folder names, Codex review of W9).
const CLOUD_SYNC_FOLDER =
  /^(dropbox|onedrive|onedrive\s*[-–—]\s*.+|google ?drive|my drive|icloud ?drive|mobile documents|nextcloud|owncloud|pcloud ?drive|synology ?drive|box sync|megasync|mega downloads|tresorit|proton ?drive|creative cloud files)$/i;

export interface LocationInput {
  path: string;
  platform: NodeJS.Platform;
  /** statfs f_type, when known (Linux). */
  fsType?: number;
  /**
   * Where the path really is, when known: a mapped drive letter (Z:) or a link resolves to the
   * \\\\server\\share it points at (see realLocation).
   */
  realPath?: string;
}

/**
 * The path as Windows really stores it: the nearest folder that exists, resolved, with the rest
 * added back. A mapped network drive resolves to its \\\\server\\share path, so it's caught like
 * one, with no outside program to fail (Codex review of W9). Undefined when nothing resolves.
 */
export function realLocation(path: string): string | undefined {
  let probe = path;
  let rest = '';
  for (let i = 0; i < 64 && !existsSync(probe); i++) {
    const up = dirname(probe);
    if (up === probe) return undefined;
    rest = probe.slice(up.length) + rest;
    probe = up;
  }
  try {
    return realpathSync.native(probe) + rest;
  } catch {
    // Can't resolve this far (a folder on a share it may not read): the drive itself, below.
  }
  // A drive letter's root resolves even when a folder on it doesn't (Codex review of 177ae42).
  const drive = /^[A-Za-z]:/.exec(path)?.[0];
  if (drive) {
    try {
      const root = realpathSync.native(`${drive}\\`);
      if (UNC.test(root)) return root.replace(/\\$/, '') + path.slice(drive.length);
    } catch {
      // No such drive: making the folder fails on its own.
    }
  }
  return undefined;
}

/** A \\\\server\\share (or //server/share) path; \\\\?\\C:\\ is a local long path, not one. */
const UNC = /^(?:\\\\|\/\/)(?!\?\\[A-Za-z]:)/;

/**
 * Box Drive and MEGA put their folder straight in your user folder (C:\\Users\\you\\Box); a
 * folder with that plain name anywhere else is just a folder (Codex reviews of W9).
 */
const HOME_SYNC_ROOT = /^(?:[A-Za-z]:[\\/]+Users|\/home|\/Users)[\\/]+[^\\/]+[\\/]+(box|mega)(?:[\\/]|$)/i;

/** Pure decision: returns why a location is unsafe, or null if it looks fine. */
export function unsafeLocationReason({ path, platform, fsType, realPath }: LocationInput): string | null {
  if (/^(\\\\|\/\/)/.test(path)) return 'it is a network share (UNC path)';
  if (realPath && UNC.test(realPath)) return `it is on a network drive (${realPath})`;

  const cloud =
    path.split(/[\\/]+/).find((segment) => CLOUD_SYNC_FOLDER.test(segment)) ?? HOME_SYNC_ROOT.exec(path)?.[1];
  if (cloud) return `it is inside a cloud-sync folder ("${cloud}")`;

  if (platform === 'linux' && fsType !== undefined) {
    const name = UNSAFE_FS_TYPES.get(fsType >>> 0);
    if (name) return `it is on a ${name} filesystem`;
  }
  return null;
}

/** Creates the data folder if needed and throws if it is somewhere SQLite can't be trusted. */
export function assertSafeDatabaseLocation(dir: string): void {
  // The path alone first, so no folder is made on a share or in a sync folder (pre-beta review);
  // the disk is asked only after the text alone passes, so an offline share can't stall it.
  const byText = unsafeLocationReason({ path: dir, platform: process.platform });
  if (byText) throw unsafe(dir, byText);
  const byPath = unsafeLocationReason({ path: dir, platform: process.platform, realPath: realLocation(dir) });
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
