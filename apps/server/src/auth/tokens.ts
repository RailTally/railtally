import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 256 bits of randomness, URL-safe. Used for session cookies, setup tokens, flow ids. */
export const randomToken = (): string => randomBytes(32).toString('base64url');

/** What gets stored instead of the token itself. */
export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Constant-time string comparison (via fixed-length hashes, so lengths don't leak either). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}
