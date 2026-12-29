// The desktop app's own small settings file (in Electron's userData folder): which folder holds
// the collection and which port the local server uses. Only these two. The collection itself is
// never in userData: the Microsoft Store version deletes that folder when the app is uninstalled.
// No Electron imports here, so the rules can be tested with plain Node.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, win32 } from 'node:path';
// Only the folder check: the window process must not load the whole server (native modules).
import { realLocation, unsafeLocationReason } from '@railtally/server/db-location';
import en from './locales/en.json' with { type: 'json' };

export interface DesktopSettings {
  /** Folder with railtally.sqlite, attachments and backups. Null until chosen on first run. */
  dataDir: string | null;
  /** Port the local server listens on. Kept, so the address (and what the browser stored for it) stays the same. */
  port: number;
}

/** A port few other programs use; another is picked if it's taken. */
export const PREFERRED_PORT = 47817;

export function readSettings(file: string): DesktopSettings {
  const fallback: DesktopSettings = { dataDir: null, port: PREFERRED_PORT };
  if (!existsSync(file)) return fallback;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<DesktopSettings>;
    return {
      dataDir: typeof raw.dataDir === 'string' && raw.dataDir ? raw.dataDir : null,
      port:
        Number.isInteger(raw.port) && (raw.port as number) > 1024 && (raw.port as number) < 65536
          ? (raw.port as number)
          : PREFERRED_PORT,
    };
  } catch {
    return fallback;
  }
}

/** Written whole to a temporary file, then renamed, so a crash never leaves half a file. */
export function writeSettings(file: string, settings: DesktopSettings): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`);
  renameSync(temp, file);
}

/**
 * The folder to suggest on first run: Documents\RailTally, unless Documents is itself synced
 * (Windows often moves it into OneDrive) or was moved outside the person's user folder (where
 * other accounts can usually get in), then RailTally in the home folder.
 */
export function suggestedFolder(
  documents: string,
  home: string,
  platform: NodeJS.Platform,
  real: (p: string) => string | undefined = realLocation,
): string {
  const inDocuments = join(documents, 'RailTally');
  const unfit =
    unsafeLocationReason({ path: inDocuments, platform }) || outsideOwnFolders(inDocuments, platform, [home], real);
  return unfit ? join(home, 'RailTally') : inDocuments;
}

/** Why a chosen folder can't hold the database, in words for the person, or null if it's fine. */
export function folderProblem(
  path: string,
  platform: NodeJS.Platform,
  realPath?: () => string | undefined,
): string | null {
  // The text alone first: an obvious share is refused without touching it (it may be offline).
  const reason =
    unsafeLocationReason({ path, platform }) ??
    unsafeLocationReason({ path, platform, realPath: (realPath ?? (() => realLocation(path)))() });
  return reason ? text('folder.unsafe', { path, reason }) : null;
}

/**
 * Whether other Windows accounts may be able to read a chosen folder: it isn't inside this
 * person's own user folder. A folder made elsewhere, such as C:\\RailTally or a Documents moved
 * to another drive, usually takes permissions that let every account in. Judged by where it is,
 * not by reading Windows permissions.
 */
export function outsideOwnFolders(
  path: string,
  platform: NodeJS.Platform,
  ownFolders: string[],
  real: (p: string) => string | undefined = realLocation,
): boolean {
  if (platform !== 'win32') return false;
  const where = (p: string) => real(p) ?? p;
  const target = where(path);
  return !ownFolders.some((folder) => {
    const rest = win32.relative(where(folder), target);
    return rest !== '..' && !rest.startsWith('..\\') && !win32.isAbsolute(rest);
  });
}

/** The kept port if it's free, else any free one (the caller saves it for next time). */
export async function freePort(preferred: number): Promise<number> {
  const tryPort = (port: number) =>
    new Promise<number | null>((resolve) => {
      const s = createServer();
      s.once('error', () => resolve(null));
      s.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
        const got = (s.address() as { port: number }).port;
        s.close(() => resolve(got));
      });
    });
  return (await tryPort(preferred)) ?? (await tryPort(0)) ?? preferred;
}

type Strings = typeof en;
type Leaf<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaf<T[K], `${P}${K}.`>;
}[keyof T & string];

/** The desktop shell's own few screen texts (apps/desktop/src/locales/en.json). */
/**
 * The one non-web link the window hands to Windows: an email to RailTally's own address
 * (Settings → About → Report a problem). Any other mailto:, file: or custom link stays blocked.
 */
export function isReportEmail(url: string): boolean {
  try {
    // The raw text goes to the system mail app: no fragment and no tabs or line breaks, which a
    // mail app may read in its own way (Antigravity review T7).
    if (url.includes('#') || /[\t\r\n]/.test(url)) return false;
    const u = new URL(url);
    if (u.protocol !== 'mailto:' || decodeURIComponent(u.pathname).toLowerCase() !== 'info@railtally.com') return false;
    // Only a subject and a body: no other recipients slipped in through the query.
    return [...u.searchParams.keys()].every((k) => k.toLowerCase() === 'subject' || k.toLowerCase() === 'body');
  } catch {
    return false;
  }
}

/** The server log's size limit: past it, the log becomes `<name>.old` (one old copy kept). */
export const LOG_LIMIT = 5 * 1024 * 1024;

/**
 * Keeps the log from growing without end (pre-beta review 2026-12-10): once it passes `limit`
 * bytes it's renamed to `<file>.old`, replacing the previous old copy, and a new log starts.
 * Never throws: Windows refuses the rename while another program holds either file open (the
 * Help menu opens them). Returns whether the log may still be written to: false when it's past
 * twice the limit and couldn't be moved, so the caller stops writing until a later try works.
 */
export function rotateLog(file: string, limit = LOG_LIMIT): boolean {
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    return true; // no log yet
  }
  if (size <= limit) return true;
  try {
    renameSync(file, `${file}.old`);
    return true;
  } catch {
    return size <= limit * 2;
  }
}

export function text(key: Leaf<Strings>, values: Record<string, string> = {}): string {
  let node: unknown = en;
  for (const part of key.split('.')) node = (node as Record<string, unknown>)[part];
  return String(node).replace(/\{\{(\w+)\}\}/g, (_, name: string) => values[name] ?? '');
}
