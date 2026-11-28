// OpenID Connect login (Authelia, Keycloak, Authentik, Google…): authorization code
// flow with PKCE, state and nonce, via openid-client.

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

/** Interface so routes can be tested without a real identity provider. */
export interface OidcProvider {
  readonly displayName: string;
  begin(returnTo: string): Promise<{ redirectTo: string; flow: OidcFlow }>;
  /** `callbackUrl` must be the public URL the browser was sent back to. Throws on any failure. */
  complete(callbackUrl: URL, flow: OidcFlow): Promise<OidcClaims>;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

export function createOidcProvider(
  cfg: OidcConfig,
  redirectUri: string,
  options: { allowInsecureForTests?: boolean } = {},
): OidcProvider {
  let discovered: Promise<oidc.Configuration> | null = null;

  // Discovery is lazy and retried, so RailTally starts even if the identity provider is down.
  const configuration = () => {
    discovered ??= oidc
      .discovery(
        new URL(cfg.issuer),
        cfg.clientId,
        undefined,
        cfg.tokenAuth === 'none'
          ? oidc.None() // public client: PKCE (always sent) is the proof
          : cfg.tokenAuth === 'client_secret_post'
            ? oidc.ClientSecretPost(cfg.clientSecret)
            : oidc.ClientSecretBasic(cfg.clientSecret),
        options.allowInsecureForTests ? { execute: [oidc.allowInsecureRequests] } : undefined,
      )
      .catch((err: unknown) => {
        discovered = null;
        throw err;
      });
    return discovered;
  };

  return {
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
