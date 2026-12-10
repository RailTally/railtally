// Settings → Admin → Phones and other devices (desktop app only; roadmap 5.2, data-model §13
// 2026-12-10). Administrators with a browser login can see it; only the app's own window can
// change it, so a device on the network can't widen or close it. Turning it on needs a password
// to sign in with, because devices on the network always sign in.

import type { Db } from '@railtally/db';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { passwordHashOf } from '../auth/accounts.ts';
import type { AuthEnv } from '../auth/routes.ts';
import type { Logger } from '../logger.ts';
import type { NetworkServe } from '../network.ts';
import { say } from '../say.ts';

const Body = z.strictObject({ enabled: z.boolean() });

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

  routes.get('/api/admin/network', admin, (c) => c.json(current(c)));

  routes.put('/api/admin/network', admin, async (c) => {
    if (!opts.appWindow(c)) return c.json({ error: 'forbidden', ...say('server.network.appWindowOnly') }, 403);
    const parsed = Body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'validation_failed', fields: { enabled: ['true or false'] } }, 400);
    if (parsed.data.enabled && !canSignInOnPhone(c)) {
      return c.json({ error: 'password_needed', ...say('server.network.passwordNeeded') }, 409);
    }
    const now = await opts.network.set(db(), parsed.data.enabled);
    const user = c.get('user') as { id: string };
    opts.log.info(
      `Serve to my network turned ${parsed.data.enabled ? 'on' : 'off'} by user ${user.id}` +
        (parsed.data.enabled && !now.listening ? ' (its port could not be opened)' : '') +
        '.',
    );
    // A reset or restore may have started meanwhile (the database is being swapped).
    if (!opts.getDb()) return c.json({ error: 'starting' }, 503);
    return c.json(current(c));
  });

  return routes;
}
