// Update check (roadmap 5.8b). When an administrator turns it on (install setting
// `update.check`), the server asks GitHub's public releases API once a day for the latest
// RailTally release and remembers the answer (`update.latest`). Administrators then see
// "x.y.z is available" in the sidebar. It sends nothing about the install: no version, no id,
// no account; GitHub sees only that this address asked. It never downloads or installs anything.

import { getInstallSetting, setInstallSetting } from '@railtally/core';
import type { Db } from '@railtally/db';
import { z } from 'zod';
import type { Logger } from './logger.ts';

export const RELEASES_URL = 'https://api.github.com/repos/RailTally/railtally/releases/latest';
/** How often to ask GitHub. Checked hourly, so a failed check is retried within the day too. */
export const CHECK_EVERY = 24 * 60 * 60 * 1000;
/** A failed check is retried after this long, not on every tick. */
const RETRY_AFTER = 6 * 60 * 60 * 1000;

export interface LatestRelease {
  version: string;
  url: string;
}

export interface ReleaseClient {
  latest(): Promise<LatestRelease | null>;
}

const Release = z.object({
  tag_name: z.string().max(100),
  html_url: z.url().max(500),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
});

/** Asks GitHub for the latest published release. Null when there is none or it isn't a plain x.y.z. */
export function releaseClient(fetchImpl: typeof fetch = fetch, url = RELEASES_URL): ReleaseClient {
  return {
    async latest() {
      const res = await fetchImpl(url, {
        // GitHub refuses requests without a User-Agent; this one says nothing about the install.
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'RailTally' },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      const parsed = Release.safeParse(await res.json());
      if (!parsed.success) throw new Error('GitHub sent an answer RailTally cannot read');
      const { tag_name, html_url, draft, prerelease } = parsed.data;
      if (draft || prerelease || !parseVersion(tag_name)) return null;
      // Only links to our own repository's release pages are passed on to the web app.
      if (!isOurReleasePage(html_url)) return null;
      return { version: tag_name.trim().replace(/^v/, ''), url: html_url };
    },
  };
}

/** Only RailTally's own release pages are ever linked (checked again when read back). */
const isOurReleasePage = (url: string): boolean => {
  if (!URL.canParse(url)) return false;
  // Read as a browser would (dot segments resolved), so ".." can't step outside (Codex review).
  const u = new URL(url);
  return u.origin === 'https://github.com' && u.pathname.startsWith('/RailTally/railtally/releases/');
};

/** `0.6.1` or `v0.6.1` → [0, 6, 1]; anything else (pre-releases included) → null. */
export function parseVersion(v: string): [number, number, number] | null {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/**
 * How a newer release relates to the running one: `patch` (same x.y, a `:x.y` Docker tag picks it
 * up at the next pull) or `minor` (a new x.y or major: the tag has to change). Null when it isn't
 * newer, or either version can't be read.
 */
export function releaseKind(current: string, latest: string): 'patch' | 'minor' | null {
  const a = parseVersion(current);
  const b = parseVersion(latest);
  if (!a || !b) return null;
  for (let i = 0; i < 3; i++) {
    if ((b[i] ?? 0) > (a[i] ?? 0)) return i === 2 ? 'patch' : 'minor';
    if ((b[i] ?? 0) < (a[i] ?? 0)) return null;
  }
  return null;
}

export interface UpdateStatus {
  enabled: boolean;
  current: string;
  /** Set only when a newer release than the running one is known. */
  latest: { version: string; url: string; kind: 'patch' | 'minor' } | null;
  checkedAt: number | null;
  /** A question to GitHub is under way right now. */
  checking: boolean;
}

export interface UpdateCheck {
  /** Asks GitHub if the check is on and the last answer is old enough. Never throws. */
  tick(options?: { force?: boolean }): Promise<void>;
  status(db: Db): UpdateStatus;
}

export function createUpdateCheck(deps: {
  getDb: () => Db | null;
  version: string;
  client?: ReleaseClient;
  log: Logger;
  now?: () => number;
}): UpdateCheck {
  const client = deps.client ?? releaseClient();
  const now = deps.now ?? Date.now;
  let running: Promise<void> | null = null;
  let failedAt = 0;

  const check = async (force: boolean) => {
    const db = deps.getDb();
    if (!db || !getInstallSetting(db, 'update.check')) return;
    const last = getInstallSetting(db, 'update.latest');
    if (!force && now() - last.checkedAt < CHECK_EVERY) return;
    if (!force && now() - failedAt < RETRY_AFTER) return;
    try {
      const latest = await client.latest();
      // The database may have been swapped (restore) or the switch turned off meanwhile.
      const after = deps.getDb();
      if (!after || !getInstallSetting(after, 'update.check')) return;
      setInstallSetting(after, 'update.latest', {
        version: latest?.version ?? null,
        url: latest?.url ?? null,
        checkedAt: now(),
      });
      failedAt = 0;
      if (latest && releaseKind(deps.version, latest.version)) {
        deps.log.info(`RailTally ${latest.version} is available (running ${deps.version}): ${latest.url}`);
      }
    } catch (err) {
      failedAt = now();
      deps.log.info(`Checking for a new RailTally release failed: ${err instanceof Error ? err.message : err}`);
    }
  };

  return {
    tick(options) {
      // One check at a time; a second tick while one runs waits for it.
      running ??= check(Boolean(options?.force)).finally(() => {
        running = null;
      });
      return running;
    },
    status(db) {
      const enabled = getInstallSetting(db, 'update.check');
      const last = getInstallSetting(db, 'update.latest');
      const kind = enabled && last.version ? releaseKind(deps.version, last.version) : null;
      return {
        enabled,
        current: deps.version,
        latest:
          kind && last.version && last.url && isOurReleasePage(last.url)
            ? { version: last.version, url: last.url, kind }
            : null,
        checkedAt: enabled && last.checkedAt ? last.checkedAt : null,
        checking: running !== null,
      };
    },
  };
}
