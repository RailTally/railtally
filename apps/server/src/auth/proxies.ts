import { BlockList, isIP } from 'node:net';

/** `::ffff:198.51.100.5` (IPv4 seen through an IPv6 socket) → `198.51.100.5`. */
export function normalizeAddress(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return mapped?.[1] ?? address;
}

/**
 * Returns a function telling whether a peer address is one of the trusted reverse
 * proxies. Only those may send the trusted login header.
 */
export function proxyMatcher(entries: string[]): (address: string | undefined) => boolean {
  const list = new BlockList();
  for (const entry of entries) {
    const [ip = '', prefix] = entry.split('/');
    const type = isIP(ip) === 6 ? 'ipv6' : 'ipv4';
    if (prefix === undefined) list.addAddress(ip, type);
    else list.addSubnet(ip, Number(prefix), type);
  }
  return (address) => {
    if (!address) return false;
    const a = normalizeAddress(address);
    const family = isIP(a);
    if (family === 0) return false;
    return list.check(a, family === 6 ? 'ipv6' : 'ipv4');
  };
}

/**
 * The real client address for rate limits. A request straight from a client is its own
 * peer. A request from a trusted proxy names the client in X-Forwarded-For; each proxy
 * appends the address it saw, so we read from the right and take the first address that
 * isn't one of our proxies (anything to its left could be made up by the client).
 */
export function clientAddress(
  peer: string | undefined,
  forwardedFor: string | undefined,
  trusts: (address: string | undefined) => boolean,
): string | undefined {
  if (!peer || !forwardedFor || !trusts(peer)) return peer && normalizeAddress(peer);
  const hops = forwardedFor
    .split(',')
    .map((h) => normalizeAddress(h.trim()))
    .filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i] as string;
    if (isIP(hop) === 0) break; // garbage: fall back to the proxy itself
    if (!trusts(hop)) return hop;
    if (i === 0) return hop; // every hop is one of ours
  }
  return normalizeAddress(peer);
}
