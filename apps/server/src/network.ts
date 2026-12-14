// Desktop app: "Serve to my network" (roadmap 5.2, data-model §13 2026-12-10). The app's own
// window keeps using the server's loopback address; when this is on, the same app also answers
// phones and other computers at home, on two more ports on every network address of this
// computer:
//
// - the secure port (HTTPS, preferred 47819): RailTally itself, with a certificate from the
//   install's own certificate authority (network-cert.ts), which the phone trusts once;
// - the setup port (plain HTTP, preferred 47818): the phone setup page and that authority's
//   certificate, so a phone can get started before it trusts anything. Everything else there
//   moves to the secure port (pages) or is refused (the API), so passwords never go over it.
//
// Devices on the network always sign in: opening without signing in needs the app window's
// per-start key, which only that window has.

import type { Server } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { type AddressInfo, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { createSecureContext, type SecureContext } from 'node:tls';
import { serve } from '@hono/node-server';
import { getInstallSetting, setInstallSetting } from '@railtally/core';
import type { Db } from '@railtally/db';
import type { Logger } from './logger.ts';
import {
  type CertificateAuthority,
  issueServerCertificate,
  permittedAddress,
  type ServerCertificate,
  stillGood,
} from './network-cert.ts';
import { AUTHORITY_PATH } from './network-paths.ts';
import {
  type RunTailscale,
  TailscaleMissing,
  tailscaleCertificate,
  tailscaleError,
  tailscaleInfo,
} from './tailscale.ts';

/** Ports next to the desktop app's own (47817); others are picked if they're taken. */
export const PREFERRED_NETWORK_PORT = 47818;
export const PREFERRED_SECURE_PORT = 47819;
/** Where a phone starts: the QR code opens it. */
export const PHONE_SETUP_PATH = '/phone-setup';
/** How long requests already running may take to finish when the port closes for a reset. */
const DRAIN_LIMIT_MS = 30_000;
/** How often new network addresses are looked for (a new one needs a new certificate). */
const ADDRESS_CHECK_MS = 30_000;
/** How often Tailscale is asked to renew its certificate (it does so when a third is left). */
const TAILSCALE_RENEW_MS = 24 * 60 * 60 * 1000;
/** How often a missing Tailscale certificate is tried again. */
const TAILSCALE_RETRY_MS = 60_000;

/** Step 3: serving the Tailscale name with Tailscale's own certificate. */
export interface TailscaleStatus {
  /** The tailscale tool is on this computer. */
  installed: boolean;
  /** Connected to its tailnet. */
  running: boolean;
  /** HTTPS certificates are on for the tailnet. */
  httpsEnabled: boolean;
  /** The administrator's choice (Settings). */
  enabled: boolean;
  /** This computer's tailnet name. */
  name: string | null;
  /** Where phones on the tailnet open RailTally, once the certificate is in place. */
  url: string | null;
  /** Getting the certificate right now. */
  pending: boolean;
  /** Why there's no certificate yet (shown translated); `error` is the tool's own words. */
  problem: 'not_installed' | 'not_connected' | 'https_off' | null;
  error: string | null;
}

export interface NetworkAddress {
  /** IPv4 address of this computer on one of its networks. */
  address: string;
  /** The network adapter's name, as Windows shows it ("Wi-Fi", "Ethernet"). */
  adapter: string;
  /** The phone setup page on the setup port. */
  url: string;
  /** RailTally on the secure port; null while that port isn't open. */
  secureUrl: string | null;
}

export interface NetworkStatus {
  enabled: boolean;
  /** Listening now (false while off, or when starting it failed). */
  listening: boolean;
  /** The setup port (plain HTTP). */
  port: number | null;
  /** The secure port (HTTPS); null while it isn't open. */
  securePort: number | null;
  /** Where a phone can open it, best guess first. Empty while off. */
  addresses: NetworkAddress[];
  /** The certificate authority phones trust, once it exists. */
  certificate: { name: string; fingerprint: string; fingerprintSha1: string } | null;
  /** Why it isn't (fully) listening although it's on. */
  error: string | null;
  tailscale: TailscaleStatus;
}

export interface Listener {
  port: number;
  /**
   * Stops listening. `drain`: requests already running finish (a reset or restore sent from a
   * phone gets its answer) and this resolves at once; otherwise every connection is cut and it
   * resolves when the port is closed.
   */
  close: (drain?: boolean) => Promise<void>;
  /** HTTPS only: a new certificate for new connections, without closing the port. */
  setCertificate?: (certificate: { cert: string; key: string }) => void;
  /**
   * HTTPS only: the certificate for connections asking for this name (SNI), such as the Tailscale
   * name; null stops answering it with its own. Others keep the main certificate.
   */
  setNamedCertificate?: (name: string, certificate: { cert: string; key: string } | null) => void;
}

export interface ListenOptions {
  /** HTTPS with this certificate; plain HTTP without one. */
  certificate?: { cert: string; key: string };
  /** Answers some requests itself instead of the app (the setup port's rules). */
  gate?: (req: Request) => Response | null;
}

/** Opens a port on every network address. `port` 0 = any free one. */
export type Listen = (port: number, options?: ListenOptions) => Promise<Listener>;

export interface NetworkServe {
  status: () => NetworkStatus;
  /** Turns it on or off, saves the choice (and the ports it got), and returns the new status. */
  set: (db: Db, enabled: boolean) => Promise<NetworkStatus>;
  /** At start, and after a restore or reset swapped the database: on again only if that one says so. */
  resume: (db: Db) => Promise<void>;
  /**
   * Stops listening: at shutdown, or (`drain`) before a reset or restore swaps the database, when
   * the request that asked for it may have come through this port and still needs its answer
   * (Codex review 2026-12-10).
   */
  close: (options?: { drain?: boolean }) => Promise<void>;
  /** A new certificate if this computer has a network address the current one lacks. */
  refreshCertificate: () => void;
  /** The authority's certificate (DER) for phones to download; null while off. */
  authorityCertificate: () => Buffer | null;
  /** Turns serving the Tailscale name on or off (saved), and returns the new status. */
  setTailscale: (db: Db, enabled: boolean) => Promise<NetworkStatus>;
  /** Asks the tailscale tool again whether it's there, connected and has HTTPS on. */
  checkTailscale: () => Promise<void>;
  /** Names (no port) the secure port answers with their own certificate: Host checks allow them. */
  servedNames: () => string[];
}

const VIRTUAL = /vethernet|virtualbox|vmware|hyper-v|wsl|docker|loopback|bluetooth/i;

/** Home-network ranges: what a phone on the same Wi-Fi most likely uses. */
function rank(address: string, adapter: string): number {
  const [a, b] = address.split('.').map(Number) as [number, number];
  let r = 3;
  if (a === 192 && b === 168) r = 0;
  else if (a === 10 || (a === 172 && b >= 16 && b <= 31)) r = 1;
  // Tailscale and other carrier-grade NAT addresses work too, from a phone on the same tailnet.
  else if (a === 100 && b >= 64 && b <= 127) r = 2;
  return VIRTUAL.test(adapter) ? r + 10 : r;
}

/**
 * This computer's IPv4 addresses a phone could use, best guess first: private ones only (so no
 * loopback, no link-local 169.254.x.x, no public address), virtual adapters last.
 */
export function lanAddresses(
  port: number,
  securePort: number | null = null,
  interfaces = networkInterfaces(),
): NetworkAddress[] {
  const found: (NetworkAddress & { rank: number })[] = [];
  for (const [adapter, list] of Object.entries(interfaces)) {
    for (const i of list ?? []) {
      // Only addresses the certificate can name (Codex adversarial review 2026-12-10): a phone
      // sent to any other would fail the secure address even after trusting the certificate.
      if (i.family !== 'IPv4' || i.internal || !permittedAddress(i.address)) continue;
      found.push({
        address: i.address,
        adapter,
        url: `http://${i.address}:${port}${PHONE_SETUP_PATH}`,
        secureUrl: securePort ? `https://${i.address}:${securePort}` : null,
        rank: rank(i.address, adapter),
      });
    }
  }
  return found
    .sort((x, y) => x.rank - y.rank || x.address.localeCompare(y.address, 'en', { numeric: true }))
    .map(({ rank: _, ...a }) => a);
}

/** Private (RFC 1918) and carrier-grade NAT (100.64.0.0/10, used by Tailscale) addresses. */
function privateAddress(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return (
    a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  );
}

/**
 * Whether a device may use the network ports: this computer itself, or any private address, so
 * home Wi-Fi, other home subnets and VPNs (WireGuard, Tailscale) work. Addresses from the public
 * internet (a router port forward) are refused (Codex adversarial review 2026-12-10; the maintainer chose
 * this middle ground the same day).
 */
export function onHomeNetwork(remote: string | undefined): boolean {
  if (!remote) return false;
  const ip = remote.replace(/^::ffff:/i, '');
  if (ip === '127.0.0.1' || ip === '::1') return true;
  return isIP(ip) === 4 && privateAddress(ip);
}

const API_PATHS = /^\/(api|auth|mcp|setup|network)(\/|$)/;
/** What the setup port serves from the app, exactly. */
const SETUP_PORT_PATHS = new Set([PHONE_SETUP_PATH, '/healthz', '/api/network/phone-setup', AUTHORITY_PATH]);

/**
 * The setup port's rules: the phone setup page (and the files it needs) and the certificate
 * download are served; a page anywhere else moves to the same address on the secure port; the
 * API is refused, so no password or session goes over plain HTTP.
 */
export function setupPortGate(req: Request, securePort: number | null): Response | null {
  const url = new URL(req.url);
  // `//api/...` is still the API (Antigravity review 2026-12-10).
  const path = url.pathname.replace(/\/{2,}/g, '/');
  if (path === '/') return new Response(null, { status: 302, headers: { location: PHONE_SETUP_PATH } });
  if (SETUP_PORT_PATHS.has(path)) return null;
  // The API before anything else: a form posted here from a page is refused, not moved.
  if (API_PATHS.test(path)) return Response.json({ error: 'use_secure_address' }, { status: 403 });
  const navigation =
    req.headers.get('sec-fetch-mode') === 'navigate' || (req.headers.get('accept') ?? '').includes('text/html');
  if (navigation) {
    // Only to an address this computer's certificate can name, never wherever the Host says.
    if (!securePort || !permittedAddress(url.hostname)) {
      return Response.json({ error: 'use_secure_address' }, { status: 403 });
    }
    const target = `https://${url.hostname}:${securePort}${path}${url.search}`;
    return new Response(null, { status: 302, headers: { location: target } });
  }
  // The web app's own files (scripts, styles, icons) for the setup page.
  return null;
}

type Fetch = Parameters<typeof serve>[0]['fetch'];

/**
 * The real listener: the same app, on all IPv4 addresses (adapters come and go, so not one
 * address), answering only this computer and private addresses (onHomeNetwork).
 */
export function nodeListen(fetch: Fetch): Listen {
  return (port, options = {}) =>
    new Promise<Listener>((resolve, reject) => {
      const guarded: Fetch = (req, env) => {
        const remote = (env as { incoming?: { socket?: { remoteAddress?: string } } }).incoming?.socket?.remoteAddress;
        if (!onHomeNetwork(remote)) return new Response('Forbidden', { status: 403 });
        return options.gate?.(req) ?? fetch(req, env);
      };
      const tls = options.certificate;
      // Certificates by name: a phone asking for the Tailscale name gets Tailscale's; one asking
      // by IP address sends no name and gets the main one.
      const named = new Map<string, SecureContext>();
      const SNICallback = (servername: string, cb: (err: Error | null, ctx?: SecureContext) => void) =>
        cb(null, named.get(servername.toLowerCase()));
      const s = serve(
        {
          fetch: guarded,
          hostname: '0.0.0.0',
          port,
          ...(tls
            ? { createServer: createHttpsServer, serverOptions: { cert: tls.cert, key: tls.key, SNICallback } }
            : {}),
        },
        () => {
          s.off('error', reject);
          const server = s as Server;
          resolve({
            port: (server.address() as AddressInfo).port,
            ...(tls
              ? {
                  setCertificate: (c: { cert: string; key: string }) =>
                    (s as unknown as HttpsServer).setSecureContext({ cert: c.cert, key: c.key }),
                  setNamedCertificate: (name: string, c: { cert: string; key: string } | null) => {
                    if (c) named.set(name.toLowerCase(), createSecureContext({ cert: c.cert, key: c.key }));
                    else named.delete(name.toLowerCase());
                  },
                }
              : {}),
            close: (drain) =>
              new Promise<void>((done) => {
                if (drain) {
                  // No new connections; idle ones close now, busy ones as soon as their answer is
                  // sent (checked every quarter second, kept-alive sockets included), and anything
                  // still open after 30 seconds is cut (Codex review 2026-12-10).
                  server.close();
                  server.closeIdleConnections();
                  const started = Date.now();
                  const sweep = setInterval(() => {
                    server.closeIdleConnections();
                    server.getConnections((_, count) => {
                      if (count === 0 || Date.now() - started > DRAIN_LIMIT_MS) {
                        clearInterval(sweep);
                        server.closeAllConnections();
                      }
                    });
                  }, 250);
                  sweep.unref();
                  done();
                  return;
                }
                server.close(() => done());
                server.closeAllConnections();
              }),
          });
        },
      );
      s.once('error', reject);
    });
}

export function createNetworkServe(opts: {
  listen: Listen;
  log: Logger;
  /** Network addresses (tests pass their own). */
  addresses?: (port: number, securePort: number | null) => NetworkAddress[];
  /**
   * The install's certificate authority, loaded or made on first use. Without it there's no
   * secure port (some tests).
   */
  authority?: () => Promise<CertificateAuthority>;
  /** The tailscale tool and where its certificate is kept. Without it, no Tailscale (tests). */
  tailscale?: { run: RunTailscale; dir: string };
}): NetworkServe {
  const addresses = opts.addresses ?? ((port: number, securePort: number | null) => lanAddresses(port, securePort));
  let enabled = false;
  let setup: Listener | null = null;
  let secure: Listener | null = null;
  let authority: CertificateAuthority | null = null;
  let serverCert: ServerCertificate | null = null;
  let error: string | null = null;
  let addressCheck: ReturnType<typeof setInterval> | null = null;
  // Step 3: Tailscale.
  let tsEnabled = false;
  let tsInstalled = false;
  let tsRunning = false;
  let tsHttps = false;
  let tsName: string | null = null;
  /** The name the secure port answers with Tailscale's certificate right now. */
  let tsServed: string | null = null;
  let tsPending = false;
  let tsError: string | null = null;
  let tsTimer: ReturnType<typeof setInterval> | null = null;
  /** The last look at Tailscale got an answer. */
  let tsLookOk = false;
  /** Why the certificate isn't there, when it's not an error from the tool. */
  let tsProblem: 'not_installed' | 'not_connected' | 'https_off' | null = null;
  let tsChain: Promise<void> = Promise.resolve();
  let tsRenewedAt = 0;
  /** Bumped whenever Tailscale is turned off or the port closes: older attempts give up. */
  let tsTurn = 0;
  // One change at a time: a quick on/off/on can't leave two listeners.
  let queue: Promise<unknown> = Promise.resolve();

  const status = (): NetworkStatus => ({
    enabled,
    listening: setup !== null,
    port: setup?.port ?? null,
    securePort: secure?.port ?? null,
    addresses: setup ? addresses(setup.port, secure?.port ?? null) : [],
    certificate: authority
      ? { name: authority.name, fingerprint: authority.fingerprint, fingerprintSha1: authority.fingerprintSha1 }
      : null,
    error,
    tailscale: {
      installed: tsInstalled,
      running: tsRunning,
      httpsEnabled: tsHttps,
      enabled: tsEnabled,
      name: tsName,
      url: tsServed && secure ? `https://${tsServed}:${secure.port}` : null,
      pending: tsPending,
      problem: tsProblem,
      error: tsError,
    },
  });

  const checkTailscale = async () => {
    if (!opts.tailscale) return;
    try {
      const info = await tailscaleInfo(opts.tailscale.run);
      tsInstalled = true;
      tsLookOk = true;
      tsRunning = info.running;
      tsHttps = info.httpsEnabled;
      tsName = info.name;
    } catch (err) {
      if (err instanceof TailscaleMissing) {
        // Uninstalled: nothing left to serve the name with.
        tsInstalled = false;
        tsRunning = false;
        tsHttps = false;
        tsName = null;
        unserveTailscale();
        return;
      }
      // A failed look (a timeout, odd output) proves nothing: the last answer stands, and a
      // working name keeps working (Codex review 2026-12-10). But no new certificate is asked
      // for on that old answer.
      tsLookOk = false;
      // The tool was found (it ran and failed), so it's installed.
      tsInstalled = true;
      if (tsEnabled) tsError = tailscaleError(err);
      return;
    }
    // Disconnected, HTTPS turned off or renamed: stop answering the old name; the retry gets the
    // new one once it can (Antigravity review 2026-12-10).
    if (tsServed && !tailscaleCanServe(tsServed)) unserveTailscale();
  };

  /** Tailscale's last answer says this name can be served. */
  const tailscaleCanServe = (name: string) => tsRunning && tsHttps && tsName === name;

  /** Stops answering the served Tailscale name (keeps trying, unlike dropTailscale). */
  const unserveTailscale = () => {
    if (tsServed) secure?.setNamedCertificate?.(tsServed, null);
    tsServed = null;
  };

  /** Stops answering the Tailscale name with its certificate, and ends any attempt under way. */
  const dropTailscale = () => {
    tsTurn += 1;
    if (tsTimer) clearInterval(tsTimer);
    tsTimer = null;
    unserveTailscale();
    tsPending = false;
  };

  /**
   * Gets Tailscale's certificate and answers the Tailscale name with it. An attempt belongs to
   * one "turn": turning Tailscale off or closing the port starts a new one, and an attempt from
   * an old turn stops before asking for a certificate (that publishes the name) and before
   * using one (Codex adversarial review 2026-12-10).
   */
  const connectTailscale = (): Promise<void> => {
    if (!opts.tailscale || !tsEnabled || !secure?.setNamedCertificate || tsPending) return Promise.resolve();
    const tool = opts.tailscale;
    const turn = tsTurn;
    const current = () => turn === tsTurn && tsEnabled && Boolean(secure?.setNamedCertificate);
    tsError = null;
    tsProblem = null;
    tsPending = true;
    // One run of the tool at a time, even across turns: two `tailscale cert` runs would write the
    // same files at once (Antigravity review 2026-12-10).
    const attempt = tsChain.then(async () => {
      try {
        if (!current()) return;
        await checkTailscale();
        if (!current()) return;
        if (!tsInstalled) {
          tsProblem = 'not_installed';
          return;
        }
        // Only on a fresh answer from Tailscale (the error from the failed look is shown).
        if (!tsLookOk) return;
        if (!tsRunning || !tsName) {
          tsProblem = 'not_connected';
          return;
        }
        if (!tsHttps) {
          tsProblem = 'https_off';
          return;
        }
        const name = tsName;
        const cert = await tailscaleCertificate(tool.run, name, tool.dir);
        // Also still connected, with HTTPS and the same name, if a look meanwhile said otherwise.
        if (!current() || !tailscaleCanServe(name)) return;
        unserveTailscale();
        secure?.setNamedCertificate?.(name, cert);
        tsServed = name;
        tsRenewedAt = Date.now();
        opts.log.info(`Serving RailTally on the tailnet as ${name}.`);
      } catch (err) {
        if (!current()) return;
        tsError = tailscaleError(err);
        opts.log.error(`Tailscale certificate: ${tsError}`);
      } finally {
        if (turn === tsTurn) tsPending = false;
      }
    });
    tsChain = attempt.catch(() => {});
    return attempt;
  };

  /**
   * While Tailscale is on: tries again every minute until the certificate is in place (Tailscale
   * not connected yet at start, a timeout), then renews it once a day.
   */
  const watchTailscale = () => {
    if (tsTimer || !opts.tailscale) return;
    tsTimer = setInterval(() => {
      // Served and not due for renewal: still look every minute, so a disconnect, HTTPS turned
      // off or a rename stops the old name without anyone opening Settings (Codex review).
      if (tsServed && Date.now() - tsRenewedAt < TAILSCALE_RENEW_MS) {
        if (!tsPending) void checkTailscale();
        return;
      }
      void connectTailscale();
    }, TAILSCALE_RETRY_MS);
    tsTimer.unref();
  };

  const currentIps = () => (setup ? addresses(setup.port, null).map((a) => a.address) : []);

  const refreshCertificate = () => {
    if (!secure?.setCertificate || !authority) return;
    const ips = currentIps();
    if (stillGood(serverCert, ips)) return;
    serverCert = issueServerCertificate(authority, ips);
    secure.setCertificate(serverCert);
    opts.log.info(`New network certificate for ${serverCert.addresses.join(', ') || 'no addresses'}.`);
  };

  const stop = async (drain = false) => {
    dropTailscale();
    if (addressCheck) clearInterval(addressCheck);
    addressCheck = null;
    const running = [setup, secure].filter((l): l is Listener => l !== null);
    setup = null;
    secure = null;
    serverCert = null;
    if (running.length > 0) {
      await Promise.all(running.map((l) => l.close(drain)));
      opts.log.info('Stopped serving RailTally to the network.');
    }
  };

  /** Opens the kept port, or the preferred one, or any free one. */
  const open = async (preferred: number, kept: number | null, options?: ListenOptions) => {
    let failure: unknown = null;
    for (const port of [kept ?? preferred, 0]) {
      try {
        return await opts.listen(port, options);
      } catch (err) {
        failure = err;
      }
    }
    error = failure instanceof Error ? failure.message : String(failure);
    return null;
  };

  /** Opens both ports and saves the ones it got. */
  const start = async (db: Db, kept: { port: number | null; securePort: number | null; tailscale: boolean }) => {
    error = null;
    setup = await open(PREFERRED_NETWORK_PORT, kept.port, {
      gate: (req) => setupPortGate(req, secure?.port ?? null),
    });
    if (!setup) {
      opts.log.error(`Serving RailTally to the network failed: ${error}`);
      return;
    }
    if (opts.authority) {
      try {
        authority ??= await opts.authority();
        serverCert = issueServerCertificate(authority, currentIps());
        secure = await open(PREFERRED_SECURE_PORT, kept.securePort, { certificate: serverCert });
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
      if (!secure) opts.log.error(`The secure network port couldn't be opened: ${error}`);
    }
    if (setup.port !== kept.port || (secure && secure.port !== kept.securePort)) {
      setInstallSetting(db, 'desktop.network', {
        ...kept,
        enabled: true,
        port: setup.port,
        securePort: secure?.port ?? kept.securePort,
      });
    }
    if (secure) {
      addressCheck = setInterval(refreshCertificate, ADDRESS_CHECK_MS);
      addressCheck.unref();
      // In the background: the first certificate can take a while.
      if (tsEnabled) {
        watchTailscale();
        void connectTailscale();
      }
    }
    opts.log.info(
      `Serving RailTally to the network on port ${secure?.port ?? '(no secure port)'}, phone setup on port ${setup.port}.`,
    );
  };

  const run = <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  };

  return {
    status,
    refreshCertificate,
    checkTailscale,
    servedNames: () => (tsServed && secure ? [tsServed] : []),
    setTailscale: (db, on) =>
      run(async () => {
        const saved = getInstallSetting(db, 'desktop.network');
        setInstallSetting(db, 'desktop.network', { ...saved, tailscale: on });
        tsEnabled = on;
        tsError = null;
        tsProblem = null;
        dropTailscale();
        if (on && secure) {
          watchTailscale();
          // In the background: the first certificate can take a minute or two, and a reset or
          // shutdown must not wait behind it (Antigravity review 2026-12-10). Settings polls.
          void connectTailscale();
        }
        return status();
      }),
    authorityCertificate: () => (setup && authority ? authority.der : null),
    set: (db, on) =>
      run(async () => {
        const saved = getInstallSetting(db, 'desktop.network');
        await stop();
        enabled = on;
        tsEnabled = saved.tailscale;
        error = null;
        setInstallSetting(db, 'desktop.network', { ...saved, enabled: on });
        if (on) await start(db, saved);
        return status();
      }),
    resume: (db) =>
      run(async () => {
        const saved = getInstallSetting(db, 'desktop.network');
        enabled = saved.enabled;
        tsEnabled = saved.tailscale;
        if (!saved.enabled || setup) return;
        await start(db, saved);
      }),
    close: (options) =>
      run(async () => {
        await stop(options?.drain ?? false);
        enabled = false;
        error = null;
      }),
  };
}
