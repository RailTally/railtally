// First-run setup on a demo install (Codex adversarial review 2026-12-09, batch 9): the demo
// pool makes visitor accounts from the first minute, and they must not count as "set up".

import { openDatabase, runMigrations } from '@railtally/db';
import { users } from '@railtally/db/schema';
import { describe, expect, it } from 'vitest';
import { createInitialSetup, SetupAlreadyDoneError, setupNeeded } from '../src/auth/accounts.ts';

const fresh = () => {
  const db = openDatabase(':memory:');
  runMigrations(db, { backupDir: null });
  return db;
};
const admin = (demo: boolean) => ({
  displayName: 'Admin',
  email: null,
  collectionName: 'Trains',
  baseCurrency: 'USD',
  identity: { provider: 'local' as const, issuer: '', subject: 'admin', passwordHash: 'x' },
  demo,
});

describe('first-run setup with demo visitors already there', () => {
  it('a demo install is still set up once, by its first real account', () => {
    const db = fresh();
    // A pool sandbox's visitor: an account with no way to sign in.
    db.insert(users).values({ displayName: 'Demo visitor' }).run();
    expect(setupNeeded(db, true)).toBe(true);
    createInitialSetup(db, admin(true));
    expect(setupNeeded(db, true)).toBe(false);
    expect(() =>
      createInitialSetup(db, { ...admin(true), identity: { ...admin(true).identity, subject: 'b' } }),
    ).toThrow(SetupAlreadyDoneError);
    db.$client.close();
  });

  it('elsewhere, any account still means set up', () => {
    const db = fresh();
    db.insert(users).values({ displayName: 'Someone' }).run();
    expect(setupNeeded(db, false)).toBe(false);
    expect(() => createInitialSetup(db, admin(false))).toThrow(SetupAlreadyDoneError);
    db.$client.close();
  });
});
