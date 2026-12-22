import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getConnInfo } from '@hono/node-server/conninfo';
import { isCoreError } from '@railtally/core';
import type { Db } from '@railtally/db';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { csrf } from 'hono/csrf';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';
import { ArchiveError } from './archive.ts';
import type { ArchiveService } from './archive-service.ts';
import { userCount } from './auth/accounts.ts';
import type { FailureLimiter } from './auth/limiter.ts';
import { createOidcProvider, type OidcProvider, oidcPaths } from './auth/oidc.ts';
import { adminCanSignIn } from './auth/restore-check.ts';
import { type AuthEnv, BEARER, createAuth, DESKTOP_SETUP_HEADER, type SetupState } from './auth/routes.ts';
import { createSignInSettings } from './auth/sign-in-settings.ts';
import { safeEqual } from './auth/tokens.ts';
import { type CatalogClient, catalogClient } from './catalog-client.ts';
import type { AuthConfig, OidcConfig } from './config.ts';
import type { Demo } from './demo-sandboxes.ts';
import type { FileStore } from './files/store.ts';
import { consoleLogger, type Logger } from './logger.ts';
import { mcpRoutes } from './mcp/http.ts';
import type { NetworkServe } from './network.ts';
import { archiveRoutes } from './routes/archives.ts';
import { attachmentRoutes } from './routes/attachments.ts';
import { catalogRoutes } from './routes/catalog.ts';
import { catalogKeyRoutes, catalogSendRoutes } from './routes/catalog-send.ts';
import { clientOpRoutes } from './routes/client-ops.ts';
import { exportRoutes } from './routes/exports.ts';
import { historyRoutes } from './routes/history.ts';
import { importRoutes } from './routes/imports.ts';
import { itemRoutes } from './routes/items.ts';
import { jmriRoutes } from './routes/jmri.ts';
import { jmriOpsRoutes } from './routes/jmri-ops.ts';
import { adminSettingsRoutes, lookupRoutes } from './routes/lookup.ts';
import { networkRoutes } from './routes/network.ts';
import { orderRoutes } from './routes/orders.ts';
import { printListRoutes } from './routes/print-list.ts';
import { productRoutes } from './routes/products.ts';
import { referenceRoutes } from './routes/reference.ts';
import { reportRoutes } from './routes/reports.ts';
import { seriesRoutes } from './routes/series.ts';
import { serviceLogRoutes } from './routes/service-log.ts';
import { settingsRoutes } from './routes/settings.ts';
import { signInSettingsRoutes } from './routes/sign-in-settings.ts';
import { trackRoutes } from './routes/track.ts';
import { transferRoutes } from './routes/transfer.ts';
import { SETUP_PAGE } from './setup-page.ts';
import type { UpdateCheck } from './update-check.ts';
import { serveWebApp } from './web.ts';
import { createWikidataClient, type WikidataClient } from './wikidata.ts';

export type Health =
  | { status: 'starting' }
  | { status: 'ready'; migrationsApplied: number }
  | { status: 'failed'; reason: string };

export interface AppDeps {
  version: string;
  health: () => Health;
  getDb?: () => Db | null;
  auth?: AuthConfig;
  setup?: SetupState;
  oidc?: OidcProvider[];
  /** Builds the provider set up on the Sign-in screen (tests pass a fake). */
  makeOidcProvider?: (cfg: OidcConfig, redirectUri: string) => OidcProvider;
  log?: Logger;
  /** Peer IP of the request. Defaults to the socket address (Node server). */
  remoteAddress?: (c: Context) => string | undefined;
  limiter?: FailureLimiter;
  /** Called after first-run setup creates a collection (the server loads seed data here). */
  onCollectionCreated?: (db: Db, collectionId: string) => void;
  /** Called after a collection's "My regions" changes (the server loads newly added regions). */
  onRegionsChanged?: (db: Db, collectionId: string) => void;
  /** Built web app to serve at `/`. Omitted or missing folder = API-only (as in most tests). */
  webDir?: string;
  /** Where uploaded files live. Omitted = uploads answer 503 (most tests). */
  files?: FileStore | null;
  maxUploadBytes?: number;
  /** Install archives (admin). Omitted in most tests. */
  archives?: ArchiveService | null;
  /** Where uploaded archives are spooled before a restore. */
  tempDir?: string;
  /** Tests only: a smaller limit for an uploaded archive than the real 20 GB. */
  maxRestoreBytes?: number;
  /** Online road name lookup. Defaults to the real Wikidata client; tests pass a fake. */
  wikidata?: WikidataClient;
  /** Demo install only (RAILTALLY_DEMO): visitor sandboxes. */
  demo?: Demo | null;
  /** Desktop app: the only host names answered, port aside (anything else gets 421). Omitted = any. */
  allowedHosts?: string[] | null;
  /**
   * Desktop app's "Serve to my network" (5.2). While it's listening, a Host that is a plain IP address also
   * passes the allowedHosts check (a DNS-rebinding page can only send names), and a request whose
   * Origin is that same address passes the cross-site check (it's same-origin).
   */
  network?: NetworkServe | null;
  /** Daily check for a newer release (5.8b). Omitted = off (most tests). */
  updates?: UpdateCheck | null;
  /** Community catalog client. Defaults to the real one at catalogUrl; tests pass a fake. */
  catalog?: CatalogClient;
  catalogUrl?: string;
}

const CORE_ERROR_STATUS = {
  validation_failed: 400,
  forbidden: 403,
  not_found: 404,
  name_taken: 409,
  version_conflict: 409,
  merge_invalid: 422,
} as const;

export const DEFAULT_AUTH: AuthConfig = {
  modes: ['local'],
  publicUrl: 'http://localhost:8080',
  sessionDays: 30,
  trustedProxies: [],
  trustedHeader: null,
  oidc: [],
};

const socketAddress = (c: Context): string | undefined => {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    return undefined;
  }
};

/** Largest request body accepted from someone not signed in. */
export const ANONYMOUS_BODY_BYTES = 64 * 1024;

/**
 * The HTTP app. Routes stay thin: validate, call core, return JSON.
 * `/healthz` is the container health check: 200 only once migrations have finished.
 */
export function createApp(deps: AppDeps) {
  const { version, health } = deps;
  const authConfig = deps.auth ?? DEFAULT_AUTH;
  const app = new Hono<AuthEnv>();

  app.use('*', secureHeaders());
  // Blocks cross-site form-like requests riding on the session cookie. Hono treats a missing
  // content type as form-like and wants Origin/Sec-Fetch-Site, which browsers always send.
  // Requests with a Bearer token are exempt: a cross-site page can't attach one without a CORS
  // preflight, token clients (MCP, curl) don't send Origin, and such a request is signed in by
  // the token alone (a bad token is refused), never by the cookie. Any other Authorization
  // header (Basic added by a proxy, say) leaves the cookie or proxy login in charge, so it is
  // checked (Codex review #20).
  const publicOrigin = new URL(authConfig.publicUrl).origin;
  /** A Host header naming a plain IP address (port and IPv6 brackets ignored). */
  const ipHost = (host: string) => isIP(host.replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1')) !== 0;
  /**
   * While the desktop app serves the network: a plain IP address (DNS rebinding sends names,
   * never IP literals), or a name its secure port answers with its own certificate (the
   * Tailscale name, step 3), which another site can't point at this computer and get through TLS.
   */
  const networkHost = (host: string, c: Context) =>
    Boolean(deps.network?.status().listening) &&
    (ipHost(host) ||
      // Only over HTTPS: a plain-HTTP request (the loopback port, the setup port) never went
      // through that certificate, so DNS could have pointed the name anywhere (Antigravity
      // review 2026-12-10).
      (new URL(c.req.url).protocol === 'https:' &&
        (deps.network?.servedNames() ?? []).includes(host.toLowerCase().replace(/:\d+$/, ''))));
  const csrfCheck = csrf({
    origin: (origin, c) => {
      if (origin === publicOrigin) return true;
      // Desktop app serving the network: a page from http://192.168.1.50:47818 posting to that
      // same address is same-origin. Only plain IP addresses, as in the Host check below.
      const host = c.req.header('host') ?? '';
      // Same scheme as this request too: a page on the plain setup port isn't the secure one.
      return networkHost(host, c) && origin === `${new URL(c.req.url).protocol}//${host.toLowerCase()}`;
    },
  });
  app.use('*', (c, next) => (BEARER.test(c.req.header('authorization') ?? '') ? next() : csrfCheck(c, next)));

  if (deps.allowedHosts) {
    const allowed = new Set(deps.allowedHosts.map((h) => h.toLowerCase()));
    app.use('*', async (c, next) => {
      const host = (c.req.header('host') ?? '').toLowerCase().replace(/:\d+$/, '');
      if (!allowed.has(host) && !networkHost(c.req.header('host') ?? '', c)) {
        return c.text('Misdirected request', 421);
      }
      return next();
    });
  }

  app.get('/healthz', (c) => {
    const h = health();
    return c.json({ ...h, version }, h.status === 'ready' ? 200 : 503);
  });
  app.get('/api/version', (c) => c.json({ name: 'RailTally', version }));

  // Sign-in methods the Sign-in screen can change while running (data-model §13 2026-12-10).
  const makeProvider = deps.makeOidcProvider ?? ((cfg: OidcConfig, uri: string) => createOidcProvider(cfg, uri));
  const signIn = createSignInSettings({
    config: authConfig,
    envOidc: deps.oidc ?? [],
    getDb: deps.getDb ?? (() => null),
    makeProvider: (cfg) => makeProvider(cfg, `${authConfig.publicUrl}${oidcPaths(cfg.id).callback}`),
  });
  const auth = createAuth({
    signIn,
    config: authConfig,
    getDb: deps.getDb ?? (() => null),
    remoteAddress: deps.remoteAddress ?? socketAddress,
    setup: deps.setup ?? { token: null, windowEndsAt: null },
    oidc: deps.oidc ?? [],
    log: deps.log ?? consoleLogger,
    limiter: deps.limiter,
    onCollectionCreated: deps.onCollectionCreated,
    demo: deps.demo ?? null,
    // In the background; the answer is cached (as when an admin turns it on in Settings).
    onUpdateCheckOn: () => void deps.updates?.tick({ force: true }),
  });
  app.use('*', auth.identify);
  // Nobody signed in: requests carry at most a small JSON body (sign-in, setup, accepting an
  // invite), so anything bigger is refused before it's read into memory (L2 review A5).
  // Signed-in uploads have their own, larger limits on each route.
  const anonymousLimit = bodyLimit({
    maxSize: ANONYMOUS_BODY_BYTES,
    onError: (c) => c.json({ error: 'too_large' }, 413),
  });
  // Setup too, whoever sends it: on a demo install a visitor's cookie reaches it before the
  // token is checked (Codex review of 282c193).
  app.use('*', (c, next) => (c.get('user') && c.req.path !== '/api/setup' ? next() : anonymousLimit(c, next)));
  // Before every data route: a temporary password reaches only the password change.
  app.use('/api/*', auth.passwordChangeGate);
  if (deps.demo) app.use('*', deps.demo.guard(deps.getDb ?? (() => null)));
  app.route('/', auth.routes);
  // Data routes check collection membership, role and token scope themselves (access.ts).
  // MCP (read-only tools): API tokens only, never a cookie session (mcp/http.ts).
  const catalog = deps.catalog ?? catalogClient(deps.catalogUrl ?? 'https://catalog.railtally.app');
  app.route(
    '/',
    mcpRoutes(deps.getDb ?? (() => null), version, () => catalog),
  );
  app.route('/', referenceRoutes(deps.getDb ?? (() => null)));
  app.route('/', productRoutes(deps.getDb ?? (() => null)));
  app.route('/', seriesRoutes(deps.getDb ?? (() => null)));
  app.route('/', serviceLogRoutes(deps.getDb ?? (() => null)));
  // Before the item routes, so /items/transfer… isn't read as an item id.
  app.route(
    '/',
    transferRoutes(
      deps.getDb ?? (() => null),
      () => deps.files ?? null,
      deps.maxUploadBytes ?? 30 * 1024 * 1024,
      deps.tempDir ?? join(tmpdir(), 'railtally-tmp'),
    ),
  );
  app.route('/', itemRoutes(deps.getDb ?? (() => null)));
  app.route(
    '/',
    historyRoutes(deps.getDb ?? (() => null), () => deps.files ?? null),
  );
  app.route(
    '/',
    // A demo install never asks the catalog for its prefix rules (Antigravity review of c1da3fc).
    reportRoutes(deps.getDb ?? (() => null), deps.demo ? undefined : () => catalog),
  );
  app.route('/', trackRoutes(deps.getDb ?? (() => null)));
  app.route('/', orderRoutes(deps.getDb ?? (() => null)));
  app.route('/', clientOpRoutes(deps.getDb ?? (() => null)));
  app.route('/', settingsRoutes(deps.getDb ?? (() => null), deps.onRegionsChanged, { demo: Boolean(deps.demo) }));
  const wikidata = deps.wikidata ?? createWikidataClient(version);
  app.route(
    '/',
    lookupRoutes(deps.getDb ?? (() => null), () => wikidata),
  );
  app.route(
    '/',
    catalogRoutes(deps.getDb ?? (() => null), () => catalog),
  );
  app.route(
    '/',
    catalogSendRoutes(deps.getDb ?? (() => null), () => catalog, {
      demo: Boolean(deps.demo),
      files: () => deps.files ?? null,
    }),
  );
  app.route(
    '/',
    catalogKeyRoutes(deps.getDb ?? (() => null), () => catalog),
  );
  app.route(
    '/',
    adminSettingsRoutes(deps.getDb ?? (() => null), () => deps.updates ?? null),
  );
  app.route(
    '/',
    signInSettingsRoutes({
      getDb: deps.getDb ?? (() => null),
      signIn,
      publicUrl: authConfig.publicUrl,
      log: deps.log ?? consoleLogger,
      desktop: () => Boolean(deps.setup?.desktopKey),
      demo: Boolean(deps.demo),
    }),
  );
  if (deps.network) {
    app.route(
      '/',
      networkRoutes({
        getDb: deps.getDb ?? (() => null),
        network: deps.network,
        appWindow: (c) => {
          const key = c.req.header(DESKTOP_SETUP_HEADER);
          const desktopKey = deps.setup?.desktopKey;
          return Boolean(desktopKey && key && safeEqual(key, desktopKey));
        },
        passwordsOn: () => signIn.now().modes.includes('local'),
        log: deps.log ?? consoleLogger,
      }),
    );
  }
  app.route(
    '/',
    exportRoutes(deps.getDb ?? (() => null), () => deps.files ?? null),
  );
  app.route(
    '/',
    printListRoutes(deps.getDb ?? (() => null), () => deps.files ?? null),
  );
  app.route(
    '/',
    archiveRoutes(
      () => deps.archives ?? null,
      deps.tempDir ?? join(tmpdir(), 'railtally-restore'),
      deps.maxRestoreBytes,
      deps.maxUploadBytes ?? 30 * 1024 * 1024,
      (db) => {
        const openAsScope = deps.demo ? null : deps.setup?.desktopKey ? 'app' : 'network';
        const current = deps.getDb?.();
        if (!current || !adminCanSignIn(db, { signIn, current, openAsScope }))
          throw new ArchiveError('server.archives.noAdminCanSignIn');
      },
    ),
  );
  app.route(
    '/',
    attachmentRoutes(deps.getDb ?? (() => null), () => deps.files ?? null, deps.maxUploadBytes ?? 30 * 1024 * 1024),
  );
  app.route(
    '/',
    importRoutes(deps.getDb ?? (() => null), () => deps.files ?? null, deps.maxUploadBytes ?? 30 * 1024 * 1024),
  );
  app.route(
    '/',
    jmriRoutes(
      deps.getDb ?? (() => null),
      () => deps.files ?? null,
      deps.maxUploadBytes ?? 30 * 1024 * 1024,
      deps.tempDir ?? join(tmpdir(), 'railtally-tmp'),
    ),
  );
  app.route(
    '/',
    jmriOpsRoutes(deps.getDb ?? (() => null), () => deps.files ?? null, deps.maxUploadBytes ?? 30 * 1024 * 1024),
  );

  app.get('/setup', (c) => {
    // The setup page's one inline script runs only with this request's nonce.
    const nonce = randomBytes(16).toString('base64');
    c.header(
      'content-security-policy',
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    );
    return c.html(SETUP_PAGE.replace('<script>', `<script nonce="${nonce}">`));
  });

  // A fresh install goes to first-run setup instead of the app.
  const setupFirst = (c: Context<AuthEnv>) => {
    const db = deps.getDb?.();
    // A demo install never sends visitors to setup: they get the sign-in page with "Try the demo".
    return db && !deps.demo && userCount(db) === 0 ? c.redirect('/setup', 302) : undefined;
  };
  if (deps.webDir && existsSync(join(deps.webDir, 'index.html'))) {
    serveWebApp(app, deps.webDir, setupFirst);
  } else {
    // API-only (running from source without `npm run build`, and most tests).
    app.get(
      '/',
      (c) =>
        setupFirst(c) ??
        c.json({ name: 'RailTally', version, user: c.get('user'), note: 'Web app not built: run npm run build.' }),
    );
  }

  // Everything under /api registered AFTER this line requires a logged-in user.
  // Public API routes must be registered above it.
  app.use('/api/*', auth.requireUser);

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((err, c) => {
    // Deliberate HTTP errors from middleware (e.g. the CSRF check's 403) pass through as-is.
    if (err instanceof HTTPException) return err.getResponse();
    // Business-rule errors from core carry a stable code; map it to an HTTP status.
    if (isCoreError(err)) {
      return c.json(
        {
          error: err.code,
          message: err.message,
          ...(err.messageKey ? { messageKey: err.messageKey, params: err.params } : {}),
          ...(err.details ?? {}),
        },
        CORE_ERROR_STATUS[err.code],
      );
    }
    (deps.log ?? consoleLogger).error('Unhandled error', err);
    return c.json({ error: 'internal_error' }, 500);
  });

  return app;
}

export type App = ReturnType<typeof createApp>;
