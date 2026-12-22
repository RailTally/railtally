// The "Security check" in Settings → Admin: plain-language warnings about how this install is
// set up to be reached. Pure, so every rule is tested. It only looks at settings and accounts,
// never at the network, so it can't tell whether a router forwards a port.

import { isIP } from 'node:net';
import type { AuthMode } from '../config.ts';

export type FindingId =
  | 'plain_http_public'
  | 'password_only_public'
  | 'admin_no_two_step'
  | 'proxy_range_wide'
  | 'password_and_sso'
  | 'tokens_no_expiry'
  | 'open_without_sign_in';

export interface Finding {
  id: FindingId;
  /** `warn` = fix it before opening the install up; `info` = worth knowing. */
  level: 'warn' | 'info';
  count?: number;
}

export interface SecurityInputs {
  publicUrl: string;
  modes: AuthMode[];
  trustedProxies: string[];
  headerProxies: string[];
  /** Administrators who sign in with a password and have no two-step sign-in. */
  adminsWithoutTwoStep: number;
  /** Tokens that never expire. */
  tokensWithoutExpiry: number;
  /** "Open without signing in" is on for browsers reaching the server over the network. */
  openWithoutSignIn: boolean;
}

/** localhost, a bare name, `.local`, or a private/loopback/link-local IP: not reachable from the internet as such. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.home.arpa'))
    return true;
  const family = isIP(host);
  if (family === 4) {
    const [a = 0, b = 0] = host.split('.').map(Number);
    return (
      a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
    );
  }
  if (family === 6) return host === '::1' || /^f[cd]/.test(host) || host.startsWith('fe80');
  return !host.includes('.'); // a bare name such as "railtally"
}

/** A proxy entry that trusts far more than one machine (a whole /8, or anything). */
export function proxyRangeIsWide(entry: string): boolean {
  const [ip = '', prefix] = entry.split('/');
  if (prefix === undefined) return false;
  const bits = Number(prefix);
  return isIP(ip) === 6 ? bits < 48 : bits < 16;
}

export function securityFindings(i: SecurityInputs): Finding[] {
  const out: Finding[] = [];
  let host = '';
  let https = false;
  try {
    const url = new URL(i.publicUrl);
    host = url.hostname;
    https = url.protocol === 'https:';
  } catch {
    // an unusable address: nothing to say about it here
  }
  const publicName = host !== '' && !isPrivateHost(host);
  const hasPassword = i.modes.includes('local');
  if (publicName && !https) out.push({ id: 'plain_http_public', level: 'warn' });
  if ([...i.trustedProxies, ...i.headerProxies].some(proxyRangeIsWide))
    out.push({ id: 'proxy_range_wide', level: 'warn' });
  if (hasPassword && i.adminsWithoutTwoStep > 0)
    out.push({ id: 'admin_no_two_step', level: publicName ? 'warn' : 'info', count: i.adminsWithoutTwoStep });
  if (
    publicName &&
    hasPassword &&
    i.modes.length === 1 &&
    i.adminsWithoutTwoStep === 0 &&
    i.trustedProxies.length === 0
  )
    out.push({ id: 'password_only_public', level: 'info' });
  if (hasPassword && (i.modes.includes('oidc') || i.modes.includes('trusted_header')))
    out.push({ id: 'password_and_sso', level: publicName ? 'warn' : 'info' });
  // Anyone who can reach the address gets that account, whatever two-step sign-in says (Codex review of cc832a9).
  if (i.openWithoutSignIn) out.push({ id: 'open_without_sign_in', level: publicName ? 'warn' : 'info' });
  if (i.tokensWithoutExpiry > 0) out.push({ id: 'tokens_no_expiry', level: 'info', count: i.tokensWithoutExpiry });
  return out;
}
