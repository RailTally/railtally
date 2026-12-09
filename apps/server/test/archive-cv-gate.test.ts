import { afterEach, describe, expect, it, vi } from 'vitest';
import { silentLogger } from '../src/logger.ts';
import { startServer } from '../src/server.ts';
import { body, cleanups, runCleanups, tempConfig } from './helpers.ts';

// The JMRI CV clean-up, made to fail on demand.
const cleanup = vi.hoisted(() => ({ fail: false, calls: 0 }));
vi.mock('../src/jmri-cleanup.ts', () => ({
  removeStoredJmriCvs: async () => {
    cleanup.calls++;
    if (cleanup.fail) throw new Error('disk full');
    return { converted: 0, removed: 0 };
  },
}));

afterEach(runCleanups);

describe('no archive while stored CVs could not be removed (rule 9; Codex adversarial review 2026-12-09, batch 3)', () => {
  it('refuses archives until the clean-up works, trying it again each time', async () => {
    cleanup.fail = true;
    const server = await startServer(tempConfig(), { log: silentLogger, seed: null });
    cleanups.push(() => server.close());
    const res = await fetch(`${server.url}/api/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        method: 'local',
        username: 'admin',
        password: 'a long enough password',
        collectionName: 'Trains',
        baseCurrency: 'USD',
      }),
    });
    const cookie =
      res.headers
        .getSetCookie()
        .map((l) => l.split(';')[0] ?? '')
        .find((p) => p.startsWith('railtally_session=') && p.length > 'railtally_session='.length) ?? '';
    const archive = () =>
      fetch(`${server.url}/api/admin/archives`, {
        method: 'POST',
        headers: { cookie, origin: 'http://localhost:8080', 'content-type': 'application/json' },
        body: '{}',
      });
    const refused = await archive();
    expect(refused.status).toBe(400);
    expect((await body(refused)).message).toMatch(/decoder settings \(CVs\)/);
    const before = cleanup.calls;
    cleanup.fail = false;
    expect((await archive()).status).toBe(201);
    expect(cleanup.calls).toBe(before + 1);
    // Once it has worked it isn't run again before every archive.
    expect((await archive()).status).toBe(201);
    expect(cleanup.calls).toBe(before + 1);
  });
});
