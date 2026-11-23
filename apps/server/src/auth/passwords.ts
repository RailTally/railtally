// Local passwords: argon2id via Node's built-in crypto.argon2 (Node >= 24.7), stored as a
// standard PHC string: $argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>  (unpadded base64)

import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

/** OWASP's recommended argon2id baseline: 19 MiB memory, 2 passes, 1 lane. */
const DEFAULTS = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };

export const MIN_PASSWORD_LENGTH = 10;
/** Upper bound so a giant "password" can't be used to burn CPU. */
export const MAX_PASSWORD_LENGTH = 1024;

const b64 = (buf: Buffer) => buf.toString('base64').replace(/=+$/, '');

function derive(password: string, salt: Buffer, p: typeof DEFAULTS): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', { message: password, nonce: salt, ...p }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, DEFAULTS);
  const { memory: m, passes: t, parallelism: p } = DEFAULTS;
  return `$argon2id$v=19$m=${m},t=${t},p=${p}$${b64(salt)}$${b64(hash)}`;
}

/** Constant-time check. Returns false (never throws) for malformed stored hashes. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(stored);
  if (!match) return false;
  const [, m, t, p, saltB64, hashB64] = match as unknown as [string, string, string, string, string, string];
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await derive(password, Buffer.from(saltB64, 'base64'), {
    memory: Number(m),
    passes: Number(t),
    parallelism: Number(p),
    tagLength: expected.length,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

let dummy: Promise<string> | null = null;
/**
 * Spend the same time as a real check when the username doesn't exist, so response
 * timing doesn't reveal which usernames are valid.
 */
export async function burnPasswordCheck(password: string): Promise<false> {
  dummy ??= hashPassword('railtally-dummy-password');
  await verifyPassword(password, await dummy);
  return false;
}
