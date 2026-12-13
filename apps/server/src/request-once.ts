// Request ids for writes a browser may send again after a lost reply (W12): orders, sales, a
// priced Bought, track movements. The browser picks a UUID per form and sends it as
// Idempotency-Key; core's onceByRequest answers a repeat with the first result.

import { createHash } from 'node:crypto';
import type { OnceRequest } from '@railtally/core';
import type { Context } from 'hono';

/** The request's id and a hash of what it asks (method, path, body), or undefined without one. */
export function onceRequest(c: Context, body: unknown): OnceRequest | undefined {
  const id = c.req.header('idempotency-key');
  if (!id) return undefined;
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([c.req.method, c.req.path, body ?? null]))
    .digest('hex');
  return { id: id.slice(0, 100), fingerprint };
}
