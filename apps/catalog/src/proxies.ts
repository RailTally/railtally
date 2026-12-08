// Which peers may tell the catalog a visitor's address (X-Forwarded-For). Only the listed
// reverse proxies (Caddy): anything else on the same network, such as the demo container, is
// counted under its own address (Codex review #23). The catalog never imports from apps/server,
// so this is its own small copy of the same idea.

import { BlockList, isIP } from 'node:net';

/** `::ffff:198.51.100.5` (IPv4 seen through an IPv6 socket) → `198.51.100.5`. */
export function normalizeAddress(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return mapped?.[1] ?? address;
}

/** Parses `172.31.250.2, 10.0.0.0/8` into a matcher. Throws on an entry that isn't an address. */
export function proxyMatcher(entries: string[]): (address: string | undefined) => boolean {
  const list = new BlockList();
  for (const entry of entries) {
    const [ip = '', prefix, extra] = entry.split('/');
    const family = isIP(ip);
    const max = family === 6 ? 128 : 32;
    // Digits only: "10.0.0.1/" must not become /0 (trust everyone) (Codex review of 1690fc6).
    if (prefix !== undefined && !/^\d{1,3}$/.test(prefix))
      throw new Error(`CATALOG_TRUSTED_PROXIES: "${entry}" is not an address or address/prefix.`);
    const bits = prefix === undefined ? null : Number(prefix);
    if (family === 0 || extra !== undefined || (bits !== null && bits > max))
      throw new Error(`CATALOG_TRUSTED_PROXIES: "${entry}" is not an address or address/prefix.`);
    const type = family === 6 ? 'ipv6' : 'ipv4';
    if (bits === null) list.addAddress(ip, type);
    else list.addSubnet(ip, bits, type);
  }
  return (address) => {
    if (!address) return false;
    const a = normalizeAddress(address);
    const family = isIP(a);
    return family !== 0 && list.check(a, family === 6 ? 'ipv6' : 'ipv4');
  };
}

/**
 * The visitor's address: the socket's, or, when the socket is a trusted proxy, read from the
 * right of X-Forwarded-For: each proxy appends the address it saw, so the first one that isn't
 * one of ours is the visitor (anything to its left could be made up). Same rule as the server.
 */
export function visitorAddress(
  socket: string | undefined,
  forwardedFor: string | null,
  trusts: (address: string | undefined) => boolean,
): string {
  const peer = socket ? normalizeAddress(socket) : 'unknown';
  if (!forwardedFor || !trusts(socket)) return peer;
  const hops = forwardedFor
    .split(',')
    .map((h) => normalizeAddress(h.trim()))
    .filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i] as string;
    if (isIP(hop) === 0) break; // garbage: fall back to the proxy itself
    if (!trusts(hop) || i === 0) return hop;
  }
  return peer;
}
