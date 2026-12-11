import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';
import { z } from 'zod';

/** Thrown for problems the person running RailTally must fix. The message is shown as-is. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

export const AUTH_MODES = ['local', 'trusted_header', 'oidc'] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

const flag = z
  .enum(['0', '1', 'true', 'false'])
  .transform((v) => v === '1' || v === 'true')
  .default(false);

const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

const EnvSchema = z.object({
  /** Folder for the database, attachments and backups. Must be on local disk. */
  RAILTALLY_DATA_DIR: z.string().min(1).default('./data'),
  /** Where pre-migration and scheduled backups go. Defaults to <data>/backups. May be a network share. */
  RAILTALLY_BACKUP_DIR: z.string().min(1).optional(),
  /** Interface to listen on. 127.0.0.1 keeps it private to this machine; the Docker image sets 0.0.0.0. */
  RAILTALLY_HOST: z.string().min(1).default('127.0.0.1'),
  RAILTALLY_PORT: z.coerce.number().int().min(0).max(65535).default(8080),
  /** Skip the network-share / cloud-folder safety check. Only if you know your storage handles SQLite locking. */
  RAILTALLY_ALLOW_UNSAFE_DB_LOCATION: flag,
  /**
   * Minutes after a start with no users during which first-run setup needs no token.
   * Restarting reopens it. 0 (the default since the pre-beta review, 2026-12-10) = always require
   * the token printed in the log: a NAS or cloud server reachable before its owner opens the page
   * could otherwise be claimed by whoever gets there first.
   */
  RAILTALLY_SETUP_WINDOW_MINUTES: z.coerce.number().int().min(0).max(1440).default(0),

  // --- Demo install (railtally.app) --------------------------------------
  /** Public demo: "Try the demo" gives each visitor a private, temporary sandbox. Never on a normal install. */
  RAILTALLY_DEMO: flag,
  /**
   * Run by the desktop app (apps/desktop): first-run setup needs no token, and the server must
   * listen on this computer only (RAILTALLY_HOST 127.0.0.1 or ::1); "Serve to my network" adds a
   * second listener for the home network (network.ts).
   */
  RAILTALLY_DESKTOP: flag,
  /** Made by the desktop app at each start and set as a cookie in its own window only. */
  RAILTALLY_DESKTOP_SETUP_KEY: z.string().min(32).max(200).optional(),
  /** Most sandboxes at once; more visitors see "the demo is busy". */
  RAILTALLY_DEMO_MAX_SANDBOXES: z.coerce.number().int().min(1).max(10_000).default(200),
  /** A sandbox nobody has used for this long is deleted (checked every 5 minutes). */
  RAILTALLY_DEMO_IDLE_MINUTES: z.coerce.number().int().min(10).max(10_080).default(120),
  /** Every sandbox is deleted this long after a visitor was given it. */
  RAILTALLY_DEMO_MAX_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  /** New sandboxes per visitor address per hour. */
  RAILTALLY_DEMO_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(10),
  /** Sandboxes kept filled and ready, so "Try the demo" opens at once (0 = make each on demand). */
  RAILTALLY_DEMO_POOL: z.coerce.number().int().min(0).max(50).default(3),
  /** Location file for counting demo visits by state/province; default <data>/geo/dbip-city-lite.mmdb. */
  RAILTALLY_DEMO_GEO_FILE: z.string().min(1).optional(),

  // --- Login -------------------------------------------------------------
  /** The address people use in their browser, e.g. https://railtally.example.com. */
  RAILTALLY_PUBLIC_URL: z.url().optional(),
  /** Comma-separated: local, trusted_header, oidc. */
  RAILTALLY_AUTH_MODES: z.string().default('local'),
  RAILTALLY_SESSION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** IPs or CIDR ranges of the reverse proxy allowed to send the trusted header. */
  RAILTALLY_TRUSTED_PROXIES: z.string().optional(),
  RAILTALLY_TRUSTED_HEADER_USER: z.string().min(1).default('Remote-User'),
  RAILTALLY_TRUSTED_HEADER_NAME: z.string().min(1).default('Remote-Name'),
  RAILTALLY_TRUSTED_HEADER_EMAIL: z.string().min(1).default('Remote-Email'),
  RAILTALLY_OIDC_ISSUER: z.url().optional(),
  RAILTALLY_OIDC_CLIENT_ID: z.string().min(1).optional(),
  RAILTALLY_OIDC_CLIENT_SECRET: z.string().min(1).optional(),
  /** Path to a file holding the client secret (Docker secrets). Used when the plain variable isn't set. */
  RAILTALLY_OIDC_CLIENT_SECRET_FILE: z.string().min(1).optional(),
  RAILTALLY_OIDC_SCOPES: z.string().default('openid profile email'),
  /**
   * How RailTally proves itself to the provider. `none` = a public client (PKCE only, no
   * secret, e.g. Pocket ID). Default: client_secret_basic with a secret, none without.
   */
  RAILTALLY_OIDC_TOKEN_AUTH: z.enum(['client_secret_basic', 'client_secret_post', 'none']).optional(),
  /** Button label on the login page. */
  RAILTALLY_OIDC_NAME: z.string().min(1).default('Single sign-on'),
  /**
   * More single sign-on providers, comma-separated names (e.g. "google,authelia"). Each reads
   * RAILTALLY_OIDC_<NAME>_ISSUER, _CLIENT_ID, _CLIENT_SECRET(_FILE), _SCOPES, _TOKEN_AUTH, _NAME.
   */
  RAILTALLY_OIDC_PROVIDERS: z.string().optional(),
  /** Built web app folder. Defaults to apps/web/dist next to the server code. */
  RAILTALLY_WEB_DIR: z.string().min(1).optional(),
  /** Largest upload accepted, in MB (photos are shrunk after upload; this is the raw file). */
  RAILTALLY_MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(500).default(30),
  /** The community catalog used when an administrator turns on catalog lookups. */
  RAILTALLY_CATALOG_URL: z.url().default('https://catalog.railtally.app'),
});

export interface TrustedHeaderConfig {
  proxies: string[];
  userHeader: string;
  nameHeader: string;
  emailHeader: string;
}

export interface OidcConfig {
  /** "default" for the unnamed RAILTALLY_OIDC_* settings, else the name from RAILTALLY_OIDC_PROVIDERS. */
  id: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
  tokenAuth: 'client_secret_basic' | 'client_secret_post' | 'none';
  displayName: string;
}

export interface AuthConfig {
  modes: AuthMode[];
  /** Origin + optional path prefix, no trailing slash. */
  publicUrl: string;
  sessionDays: number;
  /**
   * Reverse proxies (IPs/CIDRs). Requests from them may name the real client in
   * X-Forwarded-For (used for login rate limits) and send the trusted login header.
   */
  trustedProxies: string[];
  trustedHeader: TrustedHeaderConfig | null;
  /** Single sign-on providers, in login-page order; empty without oidc login. */
  oidc: OidcConfig[];
  /**
   * Which parts environment variables decide (they always win over the Sign-in screen,
   * data-model §13 2026-12-10). Missing = all of them (tests and hand-built configs).
   */
  fromEnv?: { methods: boolean; sessionDays: boolean };
}

export interface Config {
  dataDir: string;
  dbPath: string;
  attachmentsDir: string;
  backupDir: string;
  host: string;
  port: number;
  allowUnsafeDbLocation: boolean;
  setupWindowMinutes: number;
  /**
   * Started by the desktop app: loopback only, requests must name this computer, and setup needs
   * no token in the app's own window (`setupKey`, its cookie). Null on every other install.
   */
  desktop: { setupKey: string } | null;
  /** Folder with the built web app; null = use the default location. */
  webDir: string | null;
  maxUploadBytes: number;
  /** Community catalog address (used only when an admin turns lookups on). */
  catalogUrl: string;
  auth: AuthConfig;
  /** Demo install settings; null on a normal install. */
  demo: DemoConfig | null;
}

export interface DemoConfig {
  maxSandboxes: number;
  idleMinutes: number;
  maxHours: number;
  perHour: number;
  /** Ready sandboxes kept waiting for visitors. */
  pool: number;
  /** DB-IP city file for the visit counts by state/province (deploy/geo-update.sh puts it there). */
  geoFile: string;
}

/** True for a bare IP or an IP/prefix CIDR range. */
export function isIpOrCidr(value: string): boolean {
  const [ip, prefix, extra] = value.split('/');
  if (extra !== undefined || !ip) return false;
  const family = isIP(ip);
  if (family === 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d+$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  const dataDir = resolve(e.RAILTALLY_DATA_DIR);
  return {
    dataDir,
    dbPath: join(dataDir, 'railtally.sqlite'),
    attachmentsDir: join(dataDir, 'attachments'),
    backupDir: resolve(e.RAILTALLY_BACKUP_DIR ?? join(dataDir, 'backups')),
    host: e.RAILTALLY_HOST,
    port: e.RAILTALLY_PORT,
    allowUnsafeDbLocation: e.RAILTALLY_ALLOW_UNSAFE_DB_LOCATION,
    setupWindowMinutes: e.RAILTALLY_SETUP_WINDOW_MINUTES,
    desktop: desktopConfig(e),
    webDir: e.RAILTALLY_WEB_DIR ? resolve(e.RAILTALLY_WEB_DIR) : null,
    maxUploadBytes: e.RAILTALLY_MAX_UPLOAD_MB * 1024 * 1024,
    catalogUrl: e.RAILTALLY_CATALOG_URL,
    auth: loadAuthConfig(e, env),
    demo: e.RAILTALLY_DEMO
      ? {
          maxSandboxes: e.RAILTALLY_DEMO_MAX_SANDBOXES,
          idleMinutes: e.RAILTALLY_DEMO_IDLE_MINUTES,
          maxHours: e.RAILTALLY_DEMO_MAX_HOURS,
          perHour: e.RAILTALLY_DEMO_PER_HOUR,
          pool: e.RAILTALLY_DEMO_POOL,
          geoFile: e.RAILTALLY_DEMO_GEO_FILE
            ? resolve(e.RAILTALLY_DEMO_GEO_FILE)
            : join(dataDir, 'geo', 'dbip-city-lite.mmdb'),
        }
      : null,
  };
}

/** The desktop app's server listens on this computer only, and is never a demo. */
function desktopConfig(e: z.infer<typeof EnvSchema>): Config['desktop'] {
  if (!e.RAILTALLY_DESKTOP) return null;
  if (!['127.0.0.1', '::1', 'localhost'].includes(e.RAILTALLY_HOST)) {
    throw new ConfigError('RAILTALLY_DESKTOP: RAILTALLY_HOST must be 127.0.0.1, ::1 or localhost');
  }
  if (e.RAILTALLY_DEMO) throw new ConfigError('RAILTALLY_DESKTOP and RAILTALLY_DEMO cannot be used together');
  if (!e.RAILTALLY_DESKTOP_SETUP_KEY) {
    throw new ConfigError('RAILTALLY_DESKTOP needs RAILTALLY_DESKTOP_SETUP_KEY (the desktop app sets it)');
  }
  return { setupKey: e.RAILTALLY_DESKTOP_SETUP_KEY };
}

function loadAuthConfig(e: z.infer<typeof EnvSchema>, env: NodeJS.ProcessEnv): AuthConfig {
  const problems: string[] = [];
  const modes = [...new Set(list(e.RAILTALLY_AUTH_MODES))];
  for (const m of modes) {
    if (!(AUTH_MODES as readonly string[]).includes(m)) {
      problems.push(`RAILTALLY_AUTH_MODES: unknown mode "${m}" (use ${AUTH_MODES.join(', ')})`);
    }
  }
  if (modes.length === 0) problems.push('RAILTALLY_AUTH_MODES: choose at least one login method');

  const publicUrl = (e.RAILTALLY_PUBLIC_URL ?? `http://localhost:${e.RAILTALLY_PORT}`).replace(/\/+$/, '');

  const proxies = list(e.RAILTALLY_TRUSTED_PROXIES);
  for (const p of proxies) if (!isIpOrCidr(p)) problems.push(`RAILTALLY_TRUSTED_PROXIES: "${p}" is not an IP or CIDR`);

  let trustedHeader: TrustedHeaderConfig | null = null;
  if (modes.includes('trusted_header')) {
    if (proxies.length === 0) {
      problems.push(
        'RAILTALLY_TRUSTED_PROXIES is required with trusted_header login: list the reverse proxy IPs (e.g. 10.0.0.5). ' +
          'Without it anyone who can reach RailTally directly could fake the header.',
      );
    }
    trustedHeader = {
      proxies,
      userHeader: e.RAILTALLY_TRUSTED_HEADER_USER,
      nameHeader: e.RAILTALLY_TRUSTED_HEADER_NAME,
      emailHeader: e.RAILTALLY_TRUSTED_HEADER_EMAIL,
    };
  }

  // Single sign-on providers (several allowed since 2026-11-29). The unnamed RAILTALLY_OIDC_*
  // settings are one provider (id "default", the original /auth/oidc/callback address); each
  // name in RAILTALLY_OIDC_PROVIDERS adds one read from RAILTALLY_OIDC_<NAME>_*.
  const oidc: OidcConfig[] = [];
  if (modes.includes('oidc')) {
    if (!e.RAILTALLY_PUBLIC_URL) {
      problems.push('RAILTALLY_PUBLIC_URL is required with oidc login (it builds the redirect address)');
    }
    const named = [...new Set(list(e.RAILTALLY_OIDC_PROVIDERS).map((n) => n.toLowerCase()))];
    if (!named.length || env.RAILTALLY_OIDC_ISSUER || env.RAILTALLY_OIDC_CLIENT_ID) {
      oidc.push(readOidcProvider(env, 'default', 'RAILTALLY_OIDC_', problems));
    }
    for (const name of named) {
      if (!/^[a-z0-9]{1,30}$/.test(name) || name === 'default') {
        problems.push(`RAILTALLY_OIDC_PROVIDERS: "${name}" must be letters and numbers only (and not "default")`);
        continue;
      }
      oidc.push(readOidcProvider(env, name, `RAILTALLY_OIDC_${name.toUpperCase()}_`, problems));
    }
  }

  if (problems.length > 0) throw new ConfigError(`Invalid login configuration:\n- ${problems.join('\n- ')}`);
  return {
    modes: modes as AuthMode[],
    publicUrl,
    sessionDays: e.RAILTALLY_SESSION_DAYS,
    trustedProxies: proxies,
    trustedHeader,
    oidc,
    fromEnv: {
      methods:
        Boolean(env.RAILTALLY_AUTH_MODES?.trim()) ||
        Object.entries(env).some(([k, v]) => k.startsWith('RAILTALLY_OIDC_') && Boolean(v?.trim())),
      sessionDays: Boolean(env.RAILTALLY_SESSION_DAYS?.trim()),
    },
  };
}

const TOKEN_AUTHS = ['client_secret_basic', 'client_secret_post', 'none'] as const;

/** One single sign-on provider from the variables starting with `prefix`. */
function readOidcProvider(env: NodeJS.ProcessEnv, id: string, prefix: string, problems: string[]): OidcConfig {
  const v = (k: string) => {
    const x = env[prefix + k]?.trim();
    return x ? x : undefined;
  };
  let secret = v('CLIENT_SECRET');
  const secretFile = v('CLIENT_SECRET_FILE');
  if (!secret && secretFile) {
    try {
      secret = readFileSync(secretFile, 'utf8').trim();
    } catch {
      problems.push(`${prefix}CLIENT_SECRET_FILE: cannot read ${secretFile}`);
    }
  }
  const issuer = v('ISSUER');
  if (!issuer) problems.push(`${prefix}ISSUER is required with oidc login`);
  else if (!z.url().safeParse(issuer).success) problems.push(`${prefix}ISSUER: "${issuer}" is not a URL`);
  const clientId = v('CLIENT_ID');
  if (!clientId) problems.push(`${prefix}CLIENT_ID is required with oidc login`);
  const rawAuth = v('TOKEN_AUTH');
  if (rawAuth && !(TOKEN_AUTHS as readonly string[]).includes(rawAuth)) {
    problems.push(`${prefix}TOKEN_AUTH: use ${TOKEN_AUTHS.join(', ')}`);
  }
  // A public client (PKCE only) needs no secret (parking lot, 2026-11-27).
  const tokenAuth = (rawAuth as OidcConfig['tokenAuth'] | undefined) ?? (secret ? 'client_secret_basic' : 'none');
  if (!secret && tokenAuth !== 'none') {
    problems.push(
      `${prefix}CLIENT_SECRET (or _FILE) is required with ${prefix}TOKEN_AUTH=${tokenAuth}; ` +
        `use ${prefix}TOKEN_AUTH=none for a public client without a secret`,
    );
  }
  const scopes = v('SCOPES') ?? 'openid profile email';
  if (!list(scopes.replaceAll(' ', ',')).includes('openid')) problems.push(`${prefix}SCOPES must include "openid"`);
  const fallbackName = id === 'default' ? 'Single sign-on' : id.charAt(0).toUpperCase() + id.slice(1);
  return {
    id,
    issuer: issuer ?? '',
    clientId: clientId ?? '',
    clientSecret: secret ?? '',
    scopes,
    tokenAuth,
    displayName: v('NAME') ?? fallbackName,
  };
}
