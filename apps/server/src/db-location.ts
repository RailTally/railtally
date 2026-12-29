// SQLite relies on file locking that network filesystems and sync clients get wrong.
// A database there works until two writes overlap, then corrupts. Refuse early instead.

import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, statfsSync, statSync } from 'node:fs';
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

/** Pure decision: returns why a location is unsafe, or null if it looks fine. */
export function unsafeLocationReason({ path, platform, fsType, realPath }: LocationInput): string | null {
  if (/^(\\\\|\/\/)/.test(path)) return 'it is a network share (UNC path)';
  if (realPath && UNC.test(realPath)) return `it is on a network drive (${realPath})`;

  // The path as typed, and where it really leads (a link, junction or subst drive into one;
  // Antigravity review R7).
  for (const where of realPath ? [path, realPath] : [path]) {
    const cloud = where.split(/[\\/]+/).find((segment) => CLOUD_SYNC_FOLDER.test(segment));
    if (cloud) return `it is inside a cloud-sync folder ("${cloud}")`;
  }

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

/** What RailTally itself makes in its data folder (plus what a disk or macOS adds). */
const OWN_ENTRIES = [
  /^railtally\.sqlite(\.before-(restore|reset)-\d+)?(-wal|-shm|-journal)?$/,
  /^attachments(\.before-(restore|reset)-\d+)?$/,
  /^(backups|archives|tmp|geo|network-certificate)$/,
  /^(restore|reset)-in-progress\.json(\.part)?$/,
  /^restore-\d+$/,
  /^(lost\+found|\.DS_Store)$/,
];

/**
 * Closes the data folder to other accounts on the computer (Linux, macOS, Docker): the database
 * isn't encrypted, so the folder's permissions are what keep others out. Closing the folder
 * covers everything in it, files from before this included. Only a folder that is RailTally's
 * alone is changed: one that is shared (sticky, like /tmp) or holds anything else may be in use
 * by other people or programs. Returns a warning when the folder stays open to others;
 * RailTally still starts. Windows has its own permissions, which this leaves alone (the desktop
 * app warns when the folder is chosen).
 */
export function keepDataFolderPrivate(dir: string, platform: NodeJS.Platform = process.platform): string | null {
  if (platform === 'win32') return null;
  let why = "RailTally couldn't change that";
  try {
    const mode = statSync(dir).mode & 0o7777;
    if ((mode & 0o077) === 0) return null;
    const others = readdirSync(dir).filter((name) => !OWN_ENTRIES.some((own) => own.test(name)));
    if (mode & 0o1000) why = "RailTally didn't change that, because it is a shared folder";
    else if (others.length) {
      // A count, not the names: they aren't RailTally's to copy into its log.
      why = `RailTally didn't change that, because the folder also holds things it didn't make (${others.length})`;
    } else {
      chmodSync(dir, mode & ~0o077);
      // Some filesystems accept the change and ignore it.
      if ((statSync(dir).mode & 0o077) === 0) return null;
    }
  } catch (err) {
    why += ` (${(err as { code?: string }).code ?? 'unknown error'})`;
  }
  return (
    `Other accounts on this computer may be able to read ${dir}. ${why}. ` +
    "The database isn't encrypted: give RailTally a folder of its own, or limit this one to the account it runs as."
  );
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
