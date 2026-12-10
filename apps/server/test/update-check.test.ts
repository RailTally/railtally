import { getInstallSetting, setInstallSetting } from '@railtally/core';
import type { Db } from '@railtally/db';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../src/logger.ts';
import {
  CHECK_EVERY,
  createUpdateCheck,
  type LatestRelease,
  parseVersion,
  RELEASES_URL,
  type ReleaseClient,
  releaseClient,
  releaseKind,
} from '../src/update-check.ts';
import { body, migratedDb, ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

const RELEASE = 'https://github.com/RailTally/railtally/releases/tag/v0.7.0';

describe('versions', () => {
  it('reads plain x.y.z, with or without a v, and nothing else', () => {
    expect(parseVersion('v0.6.1')).toEqual([0, 6, 1]);
    expect(parseVersion('1.0.0')).toEqual([1, 0, 0]);
    expect(parseVersion('0.7.0-rc.1')).toBeNull();
    expect(parseVersion('0.0.0-test')).toBeNull();
    expect(parseVersion('latest')).toBeNull();
  });

  it('says whether a newer release is a patch or a new minor/major', () => {
    expect(releaseKind('0.6.1', '0.6.2')).toBe('patch');
    expect(releaseKind('0.6.1', '0.7.0')).toBe('minor');
    expect(releaseKind('0.6.1', '1.0.0')).toBe('minor');
    expect(releaseKind('0.6.10', '0.6.9')).toBeNull(); // compared as numbers, not text
    expect(releaseKind('0.6.1', '0.6.1')).toBeNull();
    expect(releaseKind('0.7.0', '0.6.5')).toBeNull();
    expect(releaseKind('0.0.0-test', '0.7.0')).toBeNull();
  });
});

describe('releaseClient', () => {
  const answering = (status: number, json: unknown) => {
    const asked: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      asked.push({ url, headers: init?.headers as Record<string, string> });
      return new Response(JSON.stringify(json), { status });
    }) as unknown as typeof fetch;
    return { client: releaseClient(fetchImpl), asked };
  };

  it("asks GitHub's latest-release address, sending nothing about the install", async () => {
    const { client, asked } = answering(200, { tag_name: 'v0.7.0', html_url: RELEASE });
    expect(await client.latest()).toEqual({ version: '0.7.0', url: RELEASE });
    expect(asked).toEqual([
      { url: RELEASES_URL, headers: { accept: 'application/vnd.github+json', 'user-agent': 'RailTally' } },
    ]);
  });

  it('ignores pre-releases, drafts, odd tags and links outside our releases', async () => {
    for (const answer of [
      { tag_name: 'v0.7.0', html_url: RELEASE, prerelease: true },
      { tag_name: 'v0.7.0', html_url: RELEASE, draft: true },
      { tag_name: 'nightly', html_url: RELEASE },
      { tag_name: 'v0.7.0', html_url: 'https://example.com/railtally/releases/tag/v0.7.0' },
    ]) {
      expect(await answering(200, answer).client.latest()).toBeNull();
    }
    expect(await answering(404, { message: 'Not Found' }).client.latest()).toBeNull();
  });

  it('fails on an error or an answer it cannot read', async () => {
    await expect(answering(500, {}).client.latest()).rejects.toThrow('500');
    await expect(answering(200, { tag_name: 7 }).client.latest()).rejects.toThrow();
  });
});

/** A stand-in for GitHub that counts the questions. */
function fakeGitHub(answer: LatestRelease | null | Error) {
  let asked = 0;
  const client: ReleaseClient = {
    async latest() {
      asked++;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { client, asked: () => asked };
}

describe('createUpdateCheck', () => {
  const setUp = (answer: LatestRelease | null | Error, version = '0.6.1') => {
    const db = migratedDb();
    let clock = 1_000_000_000_000;
    const gh = fakeGitHub(answer);
    const updates = createUpdateCheck({
      getDb: () => db,
      version,
      client: gh.client,
      log: silentLogger,
      now: () => clock,
    });
    return { db, updates, gh, later: (ms: number) => (clock += ms) };
  };

  it('never asks while the switch is off', async () => {
    const { db, updates, gh } = setUp({ version: '0.7.0', url: RELEASE });
    await updates.tick();
    await updates.tick({ force: true });
    expect(gh.asked()).toBe(0);
    expect(updates.status(db)).toEqual({
      enabled: false,
      current: '0.6.1',
      latest: null,
      checkedAt: null,
      checking: false,
    });
  });

  it('asks once a day when on, and reports a newer release with its kind', async () => {
    const { db, updates, gh, later } = setUp({ version: '0.7.0', url: RELEASE });
    setInstallSetting(db, 'update.check', true);
    await updates.tick();
    await updates.tick();
    expect(gh.asked()).toBe(1);
    expect(updates.status(db)).toMatchObject({ latest: { version: '0.7.0', url: RELEASE, kind: 'minor' } });
    later(CHECK_EVERY - 1);
    await updates.tick();
    expect(gh.asked()).toBe(1);
    later(1);
    await updates.tick();
    expect(gh.asked()).toBe(2);
  });

  it('reports nothing when the latest release is the one running (or older)', async () => {
    const { db, updates } = setUp({ version: '0.6.1', url: RELEASE });
    setInstallSetting(db, 'update.check', true);
    await updates.tick();
    expect(updates.status(db).latest).toBeNull();
    expect(updates.status(db).checkedAt).not.toBeNull();
  });

  it('waits a few hours after a failed check instead of asking every tick', async () => {
    const { db, updates, gh, later } = setUp(new Error('offline'));
    setInstallSetting(db, 'update.check', true);
    await updates.tick();
    later(60 * 60 * 1000);
    await updates.tick();
    expect(gh.asked()).toBe(1);
    later(6 * 60 * 60 * 1000);
    await updates.tick();
    expect(gh.asked()).toBe(2);
    expect(getInstallSetting(db, 'update.latest').checkedAt).toBe(0);
  });

  it('never links anywhere but our release pages, even from a doctored database', async () => {
    const { db, updates } = setUp(null);
    setInstallSetting(db, 'update.check', true);
    for (const url of [
      'https://evil.example/update',
      'https://github.com/RailTally/railtally/releases/../../other/repo',
      'https://github.com.evil.example/RailTally/railtally/releases/tag/v9.9.9',
    ]) {
      setInstallSetting(db, 'update.latest', { version: '9.9.9', url, checkedAt: 1 });
      expect(updates.status(db).latest).toBeNull();
    }
  });

  it('hides what it found once the switch is turned off', async () => {
    const { db, updates } = setUp({ version: '0.6.2', url: RELEASE });
    setInstallSetting(db, 'update.check', true);
    await updates.tick();
    expect(updates.status(db).latest?.kind).toBe('patch');
    setInstallSetting(db, 'update.check', false);
    expect(updates.status(db)).toMatchObject({ enabled: false, latest: null, checkedAt: null });
  });
});

describe('update check routes', () => {
  it('is an admin switch; turning it on asks GitHub right away', async () => {
    let db: Db | null = null;
    const gh = fakeGitHub({ version: '0.7.0', url: RELEASE });
    const updates = createUpdateCheck({ getDb: () => db, version: '0.6.1', client: gh.client, log: silentLogger });
    const t = await ownerApp({ updates });
    db = t.db;
    const admin = (method: string, path: string, payload?: unknown) =>
      t.app.request(path, {
        method,
        headers: { cookie: t.cookie, origin: 'http://localhost:8080', 'content-type': 'application/json' },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });

    expect(await body(admin('GET', '/api/admin/update'))).toMatchObject({ enabled: false, latest: null });
    expect(await body(admin('PUT', '/api/admin/settings', { updateCheck: true }))).toMatchObject({ updateCheck: true });
    await updates.tick(); // waits for the check the switch started
    expect(gh.asked()).toBe(1);
    expect(await body(admin('GET', '/api/admin/update'))).toMatchObject({
      enabled: true,
      current: '0.6.1',
      latest: { version: '0.7.0', kind: 'minor' },
    });
    expect((await body(t.send('GET', '/settings'))).install).toMatchObject({ updateCheck: true });
    // Not for API tokens or people who aren't signed in.
    expect((await t.app.request('/api/admin/update')).status).toBe(401);
  });
});
