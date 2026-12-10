// OpenID Connect login (Authelia, Keycloak, Authentik, Google…): authorization code
// flow with PKCE, state and nonce, via openid-client. Several providers can be set up
// (2026-11-29); each has its own login and callback address (oidcPaths).

import * as oidc from 'openid-client';
import type { OidcConfig } from '../config.ts';

/** What we remember between sending the browser away and its return. */
export interface OidcFlow {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
}

export interface OidcClaims {
  issuer: string;
  subject: string;
  email: string | null;
  name: string | null;
}

/**
 * Login and callback addresses for a provider. The unnamed one ("default") keeps the original
 * /auth/oidc/callback, so redirect addresses already registered with an identity provider work.
 */
export function oidcPaths(id: string): { login: string; callback: string } {
  const base = id === 'default' ? '/auth/oidc' : `/auth/oidc/${id}`;
  return { login: `${base}/login`, callback: `${base}/callback` };
}

/** An issuer as a URL (scheme and host lower-cased, default port dropped), or as typed when it isn't one. */
const asUrl = (issuer: string): string => (URL.canParse(issuer) ? new URL(issuer).href : issuer);

/**
 * Issuers compare as URLs, the way openid-client compares them in discovery (scheme and host
 * case, default port), and without a trailing slash (providers differ on whether they add one).
 * Codex reviews 2026-12-10 went back and forth on this; the only case it gets wrong needs a
 * provider to change the letter case or port spelling of its own issuer, keeping old links.
 */
export const sameIssuer = (a: string, b: string) => asUrl(a).replace(/\/+$/, '') === asUrl(b).replace(/\/+$/, '');

/** Interface so routes can be tested without a real identity provider. */
export interface OidcProvider {
  /** "default" or the name from RAILTALLY_OIDC_PROVIDERS. */
  readonly id: string;
  /** The configured issuer URL, to tell which provider a linked sign-in belongs to. */
  readonly issuer: string;
  readonly displayName: string;
  begin(returnTo: string): Promise<{ redirectTo: string; flow: OidcFlow }>;
  /** `callbackUrl` must be the public URL the browser was sent back to. Throws on any failure. */
  complete(callbackUrl: URL, flow: OidcFlow): Promise<OidcClaims>;
}

/** The issuer a provider's metadata named, when openid-client refused it as not the expected one. */
const advertisedIssuer = (err: unknown): string | null => {
  if (!(err instanceof Error) || (err as { code?: string }).code !== 'OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED') {
    return null;
  }
  const cause = err.cause as { attribute?: string; body?: { issuer?: unknown } } | undefined;
  return cause?.attribute === 'issuer' && typeof cause.body?.issuer === 'string' ? cause.body.issuer : null;
};

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

export function createOidcProvider(
  cfg: OidcConfig,
  redirectUri: string,
  options: { allowInsecureForTests?: boolean } = {},
): OidcProvider {
  let discovered: Promise<oidc.Configuration> | null = null;

  // Discovery is lazy and retried, so RailTally starts even if the identity provider is down.
  const discover = (issuer: string) =>
    oidc.discovery(
      new URL(issuer),
      cfg.clientId,
      undefined,
      cfg.tokenAuth === 'none'
        ? oidc.None() // public client: PKCE (always sent) is the proof
        : cfg.tokenAuth === 'client_secret_post'
          ? oidc.ClientSecretPost(cfg.clientSecret)
          : oidc.ClientSecretBasic(cfg.clientSecret),
      options.allowInsecureForTests ? { execute: [oidc.allowInsecureRequests] } : undefined,
    );
  const configuration = () => {
    discovered ??= discover(cfg.issuer)
      .catch((err: unknown) => {
        // Some providers name themselves with a trailing slash (Authentik:
        // ".../application/o/railtally/"), others without; people copy it either way. Only
        // that difference is forgiven: the provider's own name must still match.
        // Retried only when the provider's own answer names exactly that address (Codex
        // adversarial review 2026-12-10): the retry must find the same provider, not another path.
        // Toggled on the URL as discovery saw it (host lower-cased, default port dropped).
        const typed = asUrl(cfg.issuer);
        const other = typed.endsWith('/') ? typed.slice(0, -1) : `${typed}/`;
        const advertised = advertisedIssuer(err);
        if (advertised === null || asUrl(advertised) !== other) throw err;
        return discover(other);
      })
      .catch((err: unknown) => {
        discovered = null;
        throw err;
      });
    return discovered;
  };

  return {
    id: cfg.id,
    issuer: cfg.issuer,
    displayName: cfg.displayName,

    async begin(returnTo) {
      const config = await configuration();
      const codeVerifier = oidc.randomPKCECodeVerifier();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const url = oidc.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri,
        scope: cfg.scopes,
        code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
        code_challenge_method: 'S256',
        state,
        nonce,
      });
      return { redirectTo: url.href, flow: { state, nonce, codeVerifier, returnTo } };
    },

    async complete(callbackUrl, flow) {
      const config = await configuration();
      const tokens = await oidc.authorizationCodeGrant(config, callbackUrl, {
        pkceCodeVerifier: flow.codeVerifier,
        expectedState: flow.state,
        expectedNonce: flow.nonce,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (!claims) throw new Error('identity provider returned no ID token');

      let email = str(claims.email);
      let name = str(claims.name) ?? str(claims.preferred_username);
      // Some providers (e.g. Authelia without a claims policy) only put these in userinfo.
      if ((!email || !name) && tokens.access_token) {
        try {
          const info = await oidc.fetchUserInfo(config, tokens.access_token, claims.sub);
          email ??= str(info.email);
          name ??= str(info.name) ?? str(info.preferred_username);
        } catch {
          // Optional extras; login still works without them.
        }
      }
      return { issuer: claims.iss, subject: claims.sub, email, name };
    },
  };
}
