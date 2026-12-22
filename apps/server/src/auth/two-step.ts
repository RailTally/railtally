// Two-step sign-in with an authenticator app (RFC 6238: 6 digits, 30 seconds, SHA-1, the
// format every authenticator app reads). Only for password sign-ins: single sign-on and a
// proxy's login have their own second step at the provider. Browser logins only.

import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Db } from '@railtally/db';
import { userRecoveryCodes, userTotp } from '@railtally/db/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';

const STEP_MS = 30_000;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const RECOVERY_CODE_COUNT = 10;

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text.toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The 6-digit code for one 30-second step. */
export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 15;
  const n = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(n % 1_000_000).padStart(6, '0');
}

const sameText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The step a typed code belongs to, allowing one step either side for clock drift; null if none. */
export function matchingStep(secret: string, typed: string, now = Date.now()): number | null {
  const code = typed.replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return null;
  const current = Math.floor(now / STEP_MS);
  let found: number | null = null;
  for (const step of [current - 1, current, current + 1]) {
    if (sameText(totpCode(secret, step), code)) found = step; // no early exit: same time either way
  }
  return found;
}

const hashCode = (code: string) => createHash('sha256').update(normalizeRecovery(code)).digest('hex');
const normalizeRecovery = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Easy to read out: no look-alike characters, two groups of five. */
function newRecoveryCode(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const s = Array.from({ length: 10 }, () => chars[randomInt(chars.length)]).join('');
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}

export interface TwoStepState {
  enabled: boolean;
  recoveryLeft: number;
}

export function isTwoStepOn(db: Db, userId: string): boolean {
  const row = db.select({ at: userTotp.enabledAt }).from(userTotp).where(eq(userTotp.userId, userId)).get();
  return row?.at != null;
}

export function twoStepState(db: Db, userId: string): TwoStepState {
  if (!isTwoStepOn(db, userId)) return { enabled: false, recoveryLeft: 0 };
  const left = db
    .select({ n: sql<number>`count(*)` })
    .from(userRecoveryCodes)
    .where(and(eq(userRecoveryCodes.userId, userId), isNull(userRecoveryCodes.usedAt)))
    .get();
  return { enabled: true, recoveryLeft: left?.n ?? 0 };
}

/** Starts (or restarts) setup: a fresh secret, not active until confirmed. Null if already on. */
export function beginTwoStep(db: Db, userId: string): string | null {
  const secret = base32Encode(randomBytes(20));
  // Looked at inside the write, so two-step turned on a moment ago is never replaced.
  return db.transaction(
    (tx) => {
      const on = tx.select().from(userTotp).where(eq(userTotp.userId, userId)).get();
      if (on?.enabledAt != null) return null;
      tx.delete(userTotp).where(eq(userTotp.userId, userId)).run();
      tx.insert(userTotp).values({ userId, secret }).run();
      return secret;
    },
    { behavior: 'immediate' },
  );
}

/** Turns it on once they type a correct first code; returns their recovery codes (shown once). */
export function confirmTwoStep(db: Db, userId: string, typed: string, now = Date.now()): string[] | null {
  return db.transaction(
    (tx) => {
      const row = tx.select().from(userTotp).where(eq(userTotp.userId, userId)).get();
      if (!row || row.enabledAt !== null) return null;
      const step = matchingStep(row.secret, typed, now);
      if (step === null) return null;
      tx.update(userTotp).set({ enabledAt: now, lastStep: step }).where(eq(userTotp.id, row.id)).run();
      tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, userId)).run();
      const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
      for (const code of codes)
        tx.insert(userRecoveryCodes)
          .values({ userId, codeHash: hashCode(code) })
          .run();
      return codes;
    },
    { behavior: 'immediate' },
  );
}

/**
 * Checks the second step at sign-in: an authenticator code (each only once) or a recovery code
 * (burned when used). Call it inside the sign-in transaction.
 */
export function checkSecondStep(db: Db, userId: string, typed: string, now = Date.now()): boolean {
  const row = db.select().from(userTotp).where(eq(userTotp.userId, userId)).get();
  if (!row || row.enabledAt === null) return true;
  const step = matchingStep(row.secret, typed, now);
  if (step !== null) {
    if (row.lastStep !== null && step <= row.lastStep) return false; // already used
    db.update(userTotp).set({ lastStep: step }).where(eq(userTotp.id, row.id)).run();
    return true;
  }
  const hash = hashCode(typed);
  const hit = db
    .select({ id: userRecoveryCodes.id })
    .from(userRecoveryCodes)
    .where(
      and(eq(userRecoveryCodes.userId, userId), eq(userRecoveryCodes.codeHash, hash), isNull(userRecoveryCodes.usedAt)),
    )
    .get();
  if (!hit) return false;
  db.update(userRecoveryCodes).set({ usedAt: now }).where(eq(userRecoveryCodes.id, hit.id)).run();
  return true;
}

export function disableTwoStep(db: Db, userId: string): void {
  db.transaction((tx) => {
    tx.delete(userTotp).where(eq(userTotp.userId, userId)).run();
    tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, userId)).run();
  });
}

/** What an authenticator app scans: no account name from us beyond the login name. */
export function otpauthUrl(secret: string, account: string, issuer = 'RailTally'): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
