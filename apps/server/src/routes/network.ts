// Settings → Admin → Phones and other devices (desktop app only; roadmap 5.2, data-model §13
// 2026-12-10). Administrators with a browser login can see it; only the app's own window can
// change it, so a device on the network can't widen or close it. Turning it on needs a password
// to sign in with, because devices on the network always sign in.

import { isIP } from 'node:net';
import type { Db } from '@railtally/db';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { passwordHashOf } from '../auth/accounts.ts';
import type { AuthEnv } from '../auth/routes.ts';
import type { Logger } from '../logger.ts';
import type { NetworkServe } from '../network.ts';
import { permittedAddress } from '../network-cert.ts';
import { AUTHORITY_PATH } from '../network-paths.ts';
import { say } from '../say.ts';

const Body = z
  .strictObject({ enabled: z.boolean().optional(), tailscale: z.boolean().optional() })
  .refine((b) => b.enabled !== undefined || b.tailscale !== undefined);

export function networkRoutes(opts: {
  getDb: () => Db | null;
  network: NetworkServe;
  /** True for a request from the desktop app's own window (its per-start key). */
  appWindow: (c: Context) => boolean;
  /** Password sign-in is on right now. */
  passwordsOn: () => boolean;
  log: Logger;
}) {
  const routes = new Hono<AuthEnv>();
  const admin: MiddlewareHandler<AuthEnv> = async (c, next) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'unauthenticated' }, 401);
    if (c.get('apiToken')) return c.json({ error: 'forbidden', reason: 'settings need a browser login' }, 403);
    if (!user.isInstanceAdmin) return c.json({ error: 'forbidden', ...say('server.network.adminsOnly') }, 403);
    if (!opts.getDb()) return c.json({ error: 'starting' }, 503);
    return next();
  };
  const db = () => opts.getDb() as Db;
  /** The admin has a password and password sign-in is on: they can sign in on the phone. */
  const canSignInOnPhone = (c: Context<AuthEnv>) =>
    opts.passwordsOn() && passwordHashOf(db(), (c.get('user') as { id: string }).id) !== null;

  const current = (c: Context<AuthEnv>) => ({
    ...opts.network.status(),
    canChange: opts.appWindow(c),
    hasPassword: canSignInOnPhone(c),
  });

  routes.get('/api/admin/network', admin, async (c) => {
    opts.network.refreshCertificate();
    await opts.network.checkTailscale();
    if (!opts.getDb()) return c.json({ error: 'starting' }, 503);
    return c.json(current(c));
  });

  // The phone setup page (public: the phone hasn't signed in yet, and may not trust the
  // certificate yet). Only while serving the network.
  routes.get('/api/network/phone-setup', (c) => {
    const now = opts.network.status();
    if (!now.listening) return c.json({ error: 'not_found' }, 404);
    opts.network.refreshCertificate();
    const host = new URL(c.req.url).hostname;
    const here = now.addresses.find((a) => a.address === host) ?? now.addresses[0];
    return c.json({
      secureUrl:
        now.securePort && isIP(host) === 4 && permittedAddress(host)
          ? `https://${host}:${now.securePort}`
          : (here?.secureUrl ?? null),
      secure: new URL(c.req.url).protocol === 'https:',
      // Only the name: the fingerprint to check is the one on the computer's screen, which
      // nobody on the network can change, never one this plain-HTTP page shows (Codex
      // adversarial review 2026-12-10).
      certificateName: now.certificate?.name ?? null,
      // A phone that came over Tailscale can use the Tailscale name instead: no setup at all.
      tailscaleUrl: /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ? now.tailscale.url : null,
    });
  });

  routes.get(AUTHORITY_PATH, () => {
    const der = opts.network.authorityCertificate();
    if (!der) return new Response('Not found', { status: 404 });
    return new Response(new Uint8Array(der), {
      headers: {
        // What phones recognise as a certificate to install.
        // No "attachment": iPhone Safari then offers to install it at once instead of saving it
        // to Files (Antigravity review 2026-12-10); the file name comes from the address.
        'content-type': 'application/x-x509-ca-cert',
        'cache-control': 'no-store',
      },
    });
  });

  routes.put('/api/admin/network', admin, async (c) => {
    if (!opts.appWindow(c)) return c.json({ error: 'forbidden', ...say('server.network.appWindowOnly') }, 403);
    const parsed = Body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'validation_failed', fields: { enabled: ['true or false'] } }, 400);
    }
    const { enabled, tailscale } = parsed.data;
    if (enabled && !canSignInOnPhone(c)) {
      return c.json({ error: 'password_needed', ...say('server.network.passwordNeeded') }, 409);
    }
    const user = c.get('user') as { id: string };
    // A reset or restore may have started while the body was read.
    if (!opts.getDb()) return c.json({ error: 'starting' }, 503);
    if (enabled !== undefined) {
      const now = await opts.network.set(db(), enabled);
      opts.log.info(
        `Serve to my network turned ${enabled ? 'on' : 'off'} by user ${user.id}` +
          (enabled && !now.listening ? ' (its port could not be opened)' : '') +
          '.',
      );
    }
    if (tailscale !== undefined && opts.getDb()) {
      await opts.network.setTailscale(db(), tailscale);
      opts.log.info(`Serving the Tailscale name turned ${tailscale ? 'on' : 'off'} by user ${user.id}.`);
    }
    // A reset or restore may have started meanwhile (the database is being swapped).
    if (!opts.getDb()) return c.json({ error: 'starting' }, 503);
    return c.json(current(c));
  });

  return routes;
}
