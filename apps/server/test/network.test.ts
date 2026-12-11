// Desktop app "Serve to my network" (roadmap 5.2, data-model §13 2026-12-10): a second port for
// phones and other computers at home. Devices on the network always sign in, reach it only by IP
// address, and only the app's own window can turn it on or off.

import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { getInstallSetting, setInstallSetting } from '@railtally/core';
import forge from 'node-forge';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { silentLogger } from '../src/logger.ts';
import {
  createNetworkServe,
  type Listen,
  lanAddresses,
  nodeListen,
  onHomeNetwork,
  PREFERRED_NETWORK_PORT,
  PREFERRED_SECURE_PORT,
  setupPortGate,
} from '../src/network.ts';
import { createAuthority, issueServerCertificate } from '../src/network-cert.ts';
import { startServer } from '../src/server.ts';
import { TailscaleMissing } from '../src/tailscale.ts';
import {
  body,
  cleanups,
  cookieHeader,
  cookiesFrom,
  json,
  migratedDb,
  ownerApp,
  runCleanups,
  tempConfig,
  testApp,
} from './helpers.ts';

afterEach(runCleanups);

const silent = { info: () => {}, warn: () => {}, error: () => {} };
const KEY = 'k'.repeat(43);
const APP = { 'x-railtally-desktop-key': KEY, host: '127.0.0.1:47817', origin: 'http://127.0.0.1:47817' };
const PHONE_HOST = '192.168.1.50:47818';
const PHONE = { host: PHONE_HOST, origin: `http://${PHONE_HOST}` };
const PASSWORD = 'a long enough password';
const SETUP = { method: 'local', username: 'ada', collectionName: 'Trains', baseCurrency: 'USD' };

/** A listen() that records ports and can refuse some, standing in for the real network. */
function fakeListen(taken: number[] = []) {
  const open = new Set<number>();
  /** Certificates each secure port was given, newest last. */
  const certs = new Map<number, string[]>();
  /** Certificates by name (Tailscale) on the secure port. */
  const named = new Map<string, string>();
  const listen: Listen = async (port, options) => {
    if (taken.includes(port)) throw new Error(`listen EADDRINUSE: address already in use 0.0.0.0:${port}`);
    const got = port === 0 ? 50000 + open.size : port;
    open.add(got);
    const tls = options?.certificate;
    if (tls) certs.set(got, [tls.cert]);
    return {
      port: got,
      close: async () => void open.delete(got),
      ...(tls
        ? {
            setCertificate: (c: { cert: string }) => certs.get(got)?.push(c.cert),
            setNamedCertificate: (name: string, c: { cert: string } | null) =>
              c ? named.set(name, c.cert) : named.delete(name),
          }
        : {}),
    };
  };
  return { listen, open, certs, named };
}

/** This computer's addresses as the tests see them; push to add one. */
const ips = ['192.168.1.50'];
const fakeAddresses = (port: number, securePort: number | null) =>
  ips.map((address) => ({
    address,
    adapter: 'Wi-Fi',
    url: `http://${address}:${port}/phone-setup`,
    secureUrl: securePort ? `https://${address}:${securePort}` : null,
  }));
/** A stand-in for the tailscale tool: `state` says what it reports. */
function fakeTailscale(state: { installed?: boolean; running?: boolean; https?: boolean; certFails?: string } = {}) {
  const { installed = true, running = true, https = true } = state;
  const name = 'pc.tail1.ts.net';
  const run = async (args: string[]) => {
    if (!installed) throw new TailscaleMissing('Tailscale is not installed');
    if (args[0] === 'status') {
      return JSON.stringify({
        BackendState: running ? 'Running' : 'Stopped',
        Self: { DNSName: `${name}.` },
        CertDomains: https ? [name] : null,
      });
    }
    if (state.certFails) throw Object.assign(new Error('failed'), { stderr: state.certFails });
    writeFileSync(args[2] ?? '', 'TS-CERT');
    writeFileSync(args[4] ?? '', 'TS-KEY');
    return '';
  };
  const dir = mkdtempSync(join(tmpdir(), 'railtally-ts-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return { run, dir };
}

/** Made once: making one takes a moment. */
const AUTHORITY = createAuthority();
const authority = async () => AUTHORITY;

describe('lanAddresses', () => {
  const nic = (address: string, extra: Partial<{ family: string; internal: boolean }> = {}) => ({
    address,
    family: 'IPv4',
    internal: false,
    netmask: '255.255.255.0',
    mac: '00:00:00:00:00:00',
    cidr: null,
    ...extra,
  });

  it('lists home-network addresses first, virtual adapters last, never loopback or link-local', () => {
    const list = lanAddresses(47818, 47819, {
      'vEthernet (WSL)': [nic('172.20.16.1')],
      Tailscale: [nic('100.101.102.103')],
      'Wi-Fi': [nic('192.168.1.50'), nic('fe80::1', { family: 'IPv6' })],
      'Loopback Pseudo-Interface 1': [nic('127.0.0.1', { internal: true })],
      Ethernet: [nic('169.254.10.2'), nic('10.0.0.8')],
      // A public address: the certificate can't name it, so a phone is never sent there.
      'Ethernet 2': [nic('203.0.113.5')],
      // biome-ignore lint/suspicious/noExplicitAny: os.networkInterfaces() shape, partly filled in
    } as any);
    expect(list.map((a) => a.address)).toEqual(['192.168.1.50', '10.0.0.8', '100.101.102.103', '172.20.16.1']);
    expect(list[0]).toEqual({
      address: '192.168.1.50',
      adapter: 'Wi-Fi',
      url: 'http://192.168.1.50:47818/phone-setup',
      secureUrl: 'https://192.168.1.50:47819',
    });
  });
});

describe('onHomeNetwork', () => {
  it('lets in this computer and private addresses: home Wi-Fi, other subnets, VPNs', () => {
    for (const ip of [
      '192.168.1.20',
      '::ffff:192.168.1.20',
      '192.168.2.20',
      '10.0.0.5',
      '172.20.1.1',
      '100.80.1.2',
      '127.0.0.1',
    ]) {
      expect(onHomeNetwork(ip), ip).toBe(true);
    }
  });

  it('refuses addresses from the public internet (a router port forward)', () => {
    for (const ip of ['203.0.113.9', '8.8.8.8', '172.32.0.1', '100.128.0.1', 'fe80::1', undefined]) {
      expect(onHomeNetwork(ip), String(ip)).toBe(false);
    }
  });
});

describe('createNetworkServe', () => {
  it('opens the preferred port, keeps it, and closes when turned off', async () => {
    const db = migratedDb();
    const fake = fakeListen();
    const net = createNetworkServe({ listen: fake.listen, log: silent, addresses: fakeAddresses });
    const on = await net.set(db, true);
    expect(on).toMatchObject({ enabled: true, listening: true, port: PREFERRED_NETWORK_PORT, error: null });
    expect(on.addresses[0]?.url).toBe(`http://192.168.1.50:${PREFERRED_NETWORK_PORT}/phone-setup`);
    expect(getInstallSetting(db, 'desktop.network')).toEqual({
      enabled: true,
      port: PREFERRED_NETWORK_PORT,
      securePort: null,
      tailscale: false,
    });
    const off = await net.set(db, false);
    expect(off).toMatchObject({ enabled: false, listening: false, port: null, addresses: [] });
    expect(fake.open.size).toBe(0);
    // The port is kept for next time, so the phone's bookmark still works.
    expect(getInstallSetting(db, 'desktop.network')).toEqual({
      enabled: false,
      port: PREFERRED_NETWORK_PORT,
      securePort: null,
      tailscale: false,
    });
  });

  it('takes another port when the preferred one is taken, and keeps that one', async () => {
    const db = migratedDb();
    const net = createNetworkServe({
      listen: fakeListen([PREFERRED_NETWORK_PORT]).listen,
      log: silent,
      addresses: fakeAddresses,
    });
    const on = await net.set(db, true);
    expect(on.port).toBe(50000);
    expect(getInstallSetting(db, 'desktop.network').port).toBe(50000);
  });

  it('says why when no port can be opened', async () => {
    const db = migratedDb();
    const net = createNetworkServe({
      listen: async () => {
        throw new Error('listen EACCES');
      },
      log: silent,
      addresses: fakeAddresses,
    });
    const on = await net.set(db, true);
    expect(on).toMatchObject({ enabled: true, listening: false, error: 'listen EACCES' });
  });

  it('comes back on at start only if it was on, on its kept port', async () => {
    const db = migratedDb();
    const first = createNetworkServe({ listen: fakeListen().listen, log: silent, addresses: fakeAddresses });
    await first.resume(db);
    expect(first.status().enabled).toBe(false);
    await first.set(db, true);
    await first.close();

    const again = createNetworkServe({ listen: fakeListen().listen, log: silent, addresses: fakeAddresses });
    await again.resume(db);
    expect(again.status()).toMatchObject({ enabled: true, listening: true, port: PREFERRED_NETWORK_PORT });
  });

  it('closed before the database is swapped, back on only if the new one says so', async () => {
    const db = migratedDb();
    const fake = fakeListen();
    const net = createNetworkServe({ listen: fake.listen, log: silent, addresses: fakeAddresses });
    await net.set(db, true);
    await net.close();
    expect(fake.open.size).toBe(0);
    // A reset (or a restore of a backup where it was off): stays off.
    await net.resume(migratedDb());
    expect(net.status()).toMatchObject({ enabled: false, listening: false });
    // The same database again (a restore where it was on): back on.
    await net.resume(db);
    expect(net.status()).toMatchObject({ enabled: true, listening: true });
  });

  it('opens the secure port with a certificate for this computer, and keeps it', async () => {
    const db = migratedDb();
    const fake = fakeListen();
    const net = createNetworkServe({ listen: fake.listen, log: silent, addresses: fakeAddresses, authority });
    expect(net.authorityCertificate()).toBeNull();
    const on = await net.set(db, true);
    expect(on).toMatchObject({
      port: PREFERRED_NETWORK_PORT,
      securePort: PREFERRED_SECURE_PORT,
      addresses: [{ secureUrl: `https://192.168.1.50:${PREFERRED_SECURE_PORT}` }],
      certificate: {
        name: AUTHORITY.name,
        fingerprint: AUTHORITY.fingerprint,
        fingerprintSha1: AUTHORITY.fingerprintSha1,
      },
      error: null,
    });
    expect(getInstallSetting(db, 'desktop.network').securePort).toBe(PREFERRED_SECURE_PORT);
    const issued = new X509Certificate(fake.certs.get(PREFERRED_SECURE_PORT)?.[0] ?? '');
    expect(issued.subjectAltName).toBe('IP Address:192.168.1.50');
    expect(issued.checkIssued(new X509Certificate(AUTHORITY.certPem))).toBe(true);
    expect(net.authorityCertificate()?.equals(AUTHORITY.der)).toBe(true);
    await net.set(db, false);
    expect(net.authorityCertificate()).toBeNull();
  });

  it('a new network address gets a new certificate, without closing the port', async () => {
    const db = migratedDb();
    const fake = fakeListen();
    const net = createNetworkServe({ listen: fake.listen, log: silent, addresses: fakeAddresses, authority });
    await net.set(db, true);
    net.refreshCertificate();
    expect(fake.certs.get(PREFERRED_SECURE_PORT)).toHaveLength(1);
    ips.push('10.0.0.8');
    try {
      net.refreshCertificate();
      const certs = fake.certs.get(PREFERRED_SECURE_PORT) ?? [];
      expect(certs).toHaveLength(2);
      expect(new X509Certificate(certs[1] ?? '').subjectAltName).toBe('IP Address:192.168.1.50, IP Address:10.0.0.8');
    } finally {
      ips.pop();
    }
  });

  it('serves the Tailscale name with its certificate when turned on, and stops when off', async () => {
    const db = migratedDb();
    const fake = fakeListen();
    const tailscale = fakeTailscale();
    const net = createNetworkServe({
      listen: fake.listen,
      log: silent,
      addresses: fakeAddresses,
      authority,
      tailscale,
    });
    await net.set(db, true);
    await net.checkTailscale();
    expect(net.status().tailscale).toMatchObject({ installed: true, running: true, httpsEnabled: true, url: null });
    // Answers at once; the certificate follows in the background.
    expect((await net.setTailscale(db, true)).tailscale).toMatchObject({ enabled: true, pending: true });
    await vi.waitFor(() =>
      expect(net.status().tailscale).toMatchObject({
        pending: false,
        url: `https://pc.tail1.ts.net:${PREFERRED_SECURE_PORT}`,
      }),
    );
    expect(fake.named.get('pc.tail1.ts.net')).toBe('TS-CERT');
    expect(net.servedNames()).toEqual(['pc.tail1.ts.net']);
    expect(getInstallSetting(db, 'desktop.network').tailscale).toBe(true);
    // Kept across a restart of the switch.
    await net.set(db, false);
    expect(net.servedNames()).toEqual([]);
    await net.set(db, true);
    await vi.waitFor(() => expect(net.servedNames()).toEqual(['pc.tail1.ts.net']));
    await net.setTailscale(db, false);
    expect(fake.named.size).toBe(0);
    expect(net.servedNames()).toEqual([]);
  });

  it('says why Tailscale cannot be used', async () => {
    const db = migratedDb();
    const make = (state: Parameters<typeof fakeTailscale>[0]) =>
      createNetworkServe({
        listen: fakeListen().listen,
        log: silent,
        addresses: fakeAddresses,
        authority,
        tailscale: fakeTailscale(state),
      });
    const missing = make({ installed: false });
    await missing.checkTailscale();
    expect(missing.status().tailscale.installed).toBe(false);
    const httpsOff = make({ https: false });
    await httpsOff.set(db, true);
    await httpsOff.setTailscale(db, true);
    await vi.waitFor(() =>
      expect(httpsOff.status().tailscale).toMatchObject({ pending: false, url: null, problem: 'https_off' }),
    );
    const denied = make({ certFails: 'Access denied: cert access denied' });
    await denied.set(db, true);
    await denied.setTailscale(db, true);
    await vi.waitFor(() => expect(denied.status().tailscale.error).toBe('Access denied: cert access denied'));
  });

  it('turning Tailscale off while it is still looking never asks for a certificate', async () => {
    const db = migratedDb();
    let release: () => void = () => {};
    const blocked = new Promise<void>((r) => {
      release = r;
    });
    const real = fakeTailscale();
    const asked: string[] = [];
    const run = async (args: string[]) => {
      asked.push(args[0] ?? '');
      if (args[0] === 'status') await blocked;
      return real.run(args);
    };
    const net = createNetworkServe({
      listen: fakeListen().listen,
      log: silent,
      addresses: fakeAddresses,
      authority,
      tailscale: { run, dir: real.dir },
    });
    await net.set(db, true);
    // Saved as on (as at start): the background attempt is waiting for Tailscale's status.
    const saved = getInstallSetting(db, 'desktop.network');
    setInstallSetting(db, 'desktop.network', { ...saved, tailscale: true });
    await net.close();
    await net.resume(db);
    await net.setTailscale(db, false);
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(asked).not.toContain('cert');
    expect(net.servedNames()).toEqual([]);
  });

  it('keeps trying when Tailscale is not ready at start, and gets there without a restart', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const db = migratedDb();
      const state = { running: false };
      const real = fakeTailscale();
      const run = async (args: string[]) => {
        if (args[0] === 'status' && !state.running) return JSON.stringify({ BackendState: 'Starting', Self: {} });
        return real.run(args);
      };
      const net = createNetworkServe({
        listen: fakeListen().listen,
        log: silent,
        addresses: fakeAddresses,
        authority,
        tailscale: { run, dir: real.dir },
      });
      await net.set(db, true);
      await net.setTailscale(db, true);
      await vi.waitFor(() => expect(net.status().tailscale.problem).toBe('not_connected'));
      state.running = true;
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(net.servedNames()).toEqual(['pc.tail1.ts.net']));
      expect(net.status().tailscale.error).toBeNull();
      await net.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not use a certificate fetched while Tailscale disconnected', async () => {
    const db = migratedDb();
    const state = { running: true };
    let release: () => void = () => {};
    const certWait = new Promise<void>((r) => {
      release = r;
    });
    const real = fakeTailscale();
    const run = async (args: string[]) => {
      if (args[0] === 'status' && !state.running) return JSON.stringify({ BackendState: 'Stopped', Self: {} });
      if (args[0] === 'cert') await certWait;
      return real.run(args);
    };
    const net = createNetworkServe({
      listen: fakeListen().listen,
      log: silent,
      addresses: fakeAddresses,
      authority,
      tailscale: { run, dir: real.dir },
    });
    await net.set(db, true);
    await net.setTailscale(db, true);
    await vi.waitFor(() => expect(net.status().tailscale.running).toBe(true));
    state.running = false;
    await net.checkTailscale();
    release();
    await vi.waitFor(() => expect(net.status().tailscale.pending).toBe(false));
    expect(net.servedNames()).toEqual([]);
    await net.close();
  });

  it('stops answering the name when Tailscale disconnects, and comes back on its own', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const db = migratedDb();
      const state = { running: true, broken: false };
      const real = fakeTailscale();
      const run = async (args: string[]) => {
        if (args[0] === 'status' && state.broken) throw new Error('timed out');
        if (args[0] === 'status' && !state.running) return JSON.stringify({ BackendState: 'Stopped', Self: {} });
        return real.run(args);
      };
      const fake = fakeListen();
      const net = createNetworkServe({
        listen: fake.listen,
        log: silent,
        addresses: fakeAddresses,
        authority,
        tailscale: { run, dir: real.dir },
      });
      await net.set(db, true);
      await net.setTailscale(db, true);
      await vi.waitFor(() => expect(net.servedNames()).toEqual(['pc.tail1.ts.net']));
      // A failed look changes nothing.
      state.broken = true;
      await net.checkTailscale();
      expect(net.servedNames()).toEqual(['pc.tail1.ts.net']);
      state.broken = false;
      // A failed look during a fetch doesn't throw the certificate away either.
      expect(net.status().tailscale.running).toBe(true);
      // Disconnected: noticed by the minute check, with nobody opening Settings.
      state.running = false;
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(net.servedNames()).toEqual([]));
      expect(fake.named.size).toBe(0);
      state.running = true;
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(net.servedNames()).toEqual(['pc.tail1.ts.net']));
      await net.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for no certificate when the look at Tailscale failed', async () => {
    const db = migratedDb();
    const state = { broken: false };
    const asked: string[] = [];
    const real = fakeTailscale();
    const run = async (args: string[]) => {
      asked.push(args[0] ?? '');
      if (args[0] === 'status' && state.broken) throw new Error('timed out');
      return real.run(args);
    };
    const net = createNetworkServe({
      listen: fakeListen().listen,
      log: silent,
      addresses: fakeAddresses,
      authority,
      tailscale: { run, dir: real.dir },
    });
    await net.set(db, true);
    await net.checkTailscale();
    state.broken = true;
    await net.setTailscale(db, true);
    await vi.waitFor(() => expect(net.status().tailscale).toMatchObject({ pending: false, error: 'timed out' }));
    expect(asked).not.toContain('cert');
    await net.close();
  });

  it('a first look that fails is not "not installed"', async () => {
    const db = migratedDb();
    const real = fakeTailscale();
    const run = async (args: string[]) => {
      if (args[0] === 'status') throw new Error('timed out');
      return real.run(args);
    };
    const net = createNetworkServe({
      listen: fakeListen().listen,
      log: silent,
      addresses: fakeAddresses,
      authority,
      tailscale: { run, dir: real.dir },
    });
    await net.set(db, true);
    await net.setTailscale(db, true);
    await vi.waitFor(() => expect(net.status().tailscale).toMatchObject({ pending: false, error: 'timed out' }));
    expect(net.status().tailscale).toMatchObject({ installed: true, problem: null });
    await net.close();
  });

  it('stops answering the name when Tailscale is uninstalled', async () => {
    const db = migratedDb();
    const state = { installed: true };
    const real = fakeTailscale();
    const run = async (args: string[]) => {
      if (!state.installed) throw new TailscaleMissing('Tailscale is not installed');
      return real.run(args);
    };
    const net = createNetworkServe({
      listen: fakeListen().listen,
      log: silent,
      addresses: fakeAddresses,
      authority,
      tailscale: { run, dir: real.dir },
    });
    await net.set(db, true);
    await net.setTailscale(db, true);
    await vi.waitFor(() => expect(net.servedNames()).toEqual(['pc.tail1.ts.net']));
    state.installed = false;
    await net.checkTailscale();
    expect(net.servedNames()).toEqual([]);
    expect(net.status().tailscale).toMatchObject({ installed: false, enabled: true });
    // And says why when it tries again (as at start).
    await net.setTailscale(db, true);
    await vi.waitFor(() => expect(net.status().tailscale).toMatchObject({ pending: false, problem: 'not_installed' }));
    await net.close();
  });

  it('a quick on, off, on leaves one listener', async () => {
    const db = migratedDb();
    const fake = fakeListen();
    const net = createNetworkServe({ listen: fake.listen, log: silent, addresses: fakeAddresses });
    await Promise.all([net.set(db, true), net.set(db, false), net.set(db, true)]);
    expect(fake.open.size).toBe(1);
    expect(net.status().listening).toBe(true);
  });
});

/** A desktop app's server with "Serve to my network" available (not yet on). */
async function desktop(password: string | null = PASSWORD) {
  const fake = fakeListen();
  const network = createNetworkServe({ listen: fake.listen, log: silent, addresses: fakeAddresses, authority });
  const t = testApp(
    { fromEnv: { methods: false, sessionDays: false } },
    { allowedHosts: ['127.0.0.1', 'localhost', '[::1]'], network },
  );
  t.setup.desktopKey = KEY;
  const res = await t.app.request('/api/setup', json({ ...SETUP, ...(password ? { password } : {}) }, APP));
  expect(res.status).toBe(201);
  const put = (enabled: unknown, headers: Record<string, string> = APP) =>
    t.app.request('/api/admin/network', {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
  return { ...t, network, fake, put };
}

/** Signs in from the phone; returns its cookie header. */
async function phoneSignIn(d: Awaited<ReturnType<typeof desktop>>) {
  const res = await d.app.request('/api/auth/login', json({ username: 'ada', password: PASSWORD }, PHONE));
  expect(res.status).toBe(200);
  return cookieHeader(cookiesFrom(res));
}

describe('Settings → Admin → Phones and other devices', () => {
  it('turns on from the app window and shows where to open it', async () => {
    const d = await desktop();
    const before = await body(d.app.request('/api/admin/network', { headers: APP }));
    expect(before).toMatchObject({ enabled: false, canChange: true, hasPassword: true });
    const on = await d.put(true);
    expect(on.status).toBe(200);
    expect(await body(on)).toMatchObject({
      enabled: true,
      listening: true,
      port: PREFERRED_NETWORK_PORT,
      securePort: PREFERRED_SECURE_PORT,
      addresses: [{ url: `http://192.168.1.50:${PREFERRED_NETWORK_PORT}/phone-setup` }],
    });
    expect((await body(d.put(false))).enabled).toBe(false);
  });

  it('needs a password to sign in with on the phone', async () => {
    const d = await desktop(null);
    expect((await body(d.app.request('/api/admin/network', { headers: APP }))).hasPassword).toBe(false);
    const res = await d.put(true);
    expect(res.status).toBe(409);
    expect((await body(res)).error).toBe('password_needed');
    expect(d.network.status().enabled).toBe(false);
  });

  it('only the app window can change it; a phone signed in as the admin only sees it', async () => {
    const d = await desktop();
    await d.put(true);
    const cookie = await phoneSignIn(d);
    const seen = await body(d.app.request('/api/admin/network', { headers: { ...PHONE, cookie } }));
    expect(seen).toMatchObject({ enabled: true, canChange: false });
    const off = await d.put(false, { ...PHONE, cookie });
    expect(off.status).toBe(403);
    expect(d.network.status().enabled).toBe(true);
    // API tokens never reach it.
    const token = await d.app.request('/api/admin/network', { headers: { ...APP, authorization: 'Bearer rt_nope' } });
    expect(token.status).toBe(401);
  });

  it('the phone setup page gets the secure address and the certificate, signed in or not', async () => {
    const d = await desktop();
    const info = () => d.app.request('/api/network/phone-setup', { headers: PHONE });
    // While off, the phone's address isn't answered at all; the app window gets a plain 404.
    expect((await info()).status).toBe(421);
    expect((await d.app.request('/api/network/phone-setup', { headers: APP })).status).toBe(404);
    expect((await d.app.request('/network/railtally-home-network.crt', { headers: APP })).status).toBe(404);
    await d.put(true);
    expect(await body(info())).toEqual({
      secureUrl: `https://192.168.1.50:${PREFERRED_SECURE_PORT}`,
      secure: false,
      certificateName: AUTHORITY.name,
      tailscaleUrl: null,
    });
    const crt = await d.app.request('/network/railtally-home-network.crt', { headers: PHONE });
    expect(crt.headers.get('content-type')).toBe('application/x-x509-ca-cert');
    expect(Buffer.from(await crt.arrayBuffer()).equals(AUTHORITY.der)).toBe(true);
  });

  it('is not there on other installs', async () => {
    const o = await ownerApp();
    const res = await o.app.request('/api/admin/network', { headers: { cookie: o.cookie } });
    expect(res.status).toBe(404);
  });
});

describe('requests from the network', () => {
  it('a phone reaches it by IP address, signs in with its password and uses it', async () => {
    const d = await desktop();
    await d.put(true);
    const cookie = await phoneSignIn(d);
    const me = await d.app.request('/api/me', { headers: { ...PHONE, cookie } });
    expect(me.status).toBe(200);
    // Same-origin writes from the phone pass the cross-site check.
    const out = await d.app.request('/api/auth/logout', { method: 'POST', headers: { ...PHONE, cookie } });
    expect(out.status).toBeLessThan(400);
  });

  it('never opens without signing in from the network, even when the app window does', async () => {
    const d = await desktop(null);
    // Turned on directly: the route would ask for a password first.
    await d.network.set(d.db, true);
    // Opening without a password in the window (the desktop default here).
    const mine = await body(d.app.request('/api/auth/status', { headers: APP }));
    expect(mine.openedAs).toBe(true);
    const phone = await body(d.app.request('/api/auth/status', { headers: PHONE }));
    expect(phone.user).toBeNull();
  });

  it('refuses names (DNS rebinding) and other sites posting to it', async () => {
    const d = await desktop();
    await d.put(true);
    const named = await d.app.request('/api/auth/status', { headers: { host: 'evil.example:47818' } });
    expect(named.status).toBe(421);
    // A form post (the kind another site's page can send without asking) from elsewhere.
    const formPost = (origin: string) =>
      d.app.request('/api/auth/logout', {
        method: 'POST',
        headers: { host: PHONE_HOST, origin, 'content-type': 'application/x-www-form-urlencoded' },
        body: 'a=1',
      });
    expect((await formPost('http://evil.example')).status).toBe(403);
    // An Origin naming another IP address than the one the request went to is cross-site too.
    expect((await formPost('http://192.168.1.99:47818')).status).toBe(403);
    expect((await formPost(`http://${PHONE_HOST}`)).status).toBeLessThan(400);
    // A page from the secure port (https) posting to the plain one isn't same-origin.
    expect((await formPost(`https://${PHONE_HOST}`)).status).toBe(403);
  });

  it('accepts the Tailscale name while it is served, and no other name', async () => {
    const fake = fakeListen();
    const network = createNetworkServe({
      listen: fake.listen,
      log: silent,
      addresses: fakeAddresses,
      authority,
      tailscale: fakeTailscale(),
    });
    const t = testApp(
      { fromEnv: { methods: false, sessionDays: false } },
      { allowedHosts: ['127.0.0.1', 'localhost', '[::1]'], network },
    );
    await network.set(t.db, true);
    const ts = { host: `pc.tail1.ts.net:${PREFERRED_SECURE_PORT}` };
    expect((await t.app.request('/api/auth/status', { headers: ts })).status).toBe(421);
    await network.setTailscale(t.db, true);
    await vi.waitFor(() => expect(network.servedNames()).toEqual(['pc.tail1.ts.net']));
    // Only over HTTPS: by plain HTTP (another port on this computer) the name proves nothing.
    expect((await t.app.request('/api/auth/status', { headers: ts })).status).toBe(421);
    const overTls = await t.app.request(`https://pc.tail1.ts.net:${PREFERRED_SECURE_PORT}/api/auth/status`, {
      headers: ts,
    });
    expect(overTls.status).toBe(200);
    expect((await t.app.request('/api/auth/status', { headers: { host: 'other.tail1.ts.net' } })).status).toBe(421);
  });

  it('while it is off, an IP address is refused like any other name', async () => {
    const d = await desktop();
    expect((await d.app.request('/api/auth/status', { headers: PHONE })).status).toBe(421);
    await d.put(true);
    expect((await d.app.request('/api/auth/status', { headers: PHONE })).status).toBe(200);
    await d.put(false);
    expect((await d.app.request('/api/auth/status', { headers: PHONE })).status).toBe(421);
  });

  it('without the network feature, an IP address is still refused (server and desktop alike)', async () => {
    const t = testApp({}, { allowedHosts: ['127.0.0.1', 'localhost', '[::1]'] });
    const res = await t.app.request('/api/auth/status', { headers: { host: PHONE_HOST } });
    expect(res.status).toBe(421);
  });
});

describe('setupPortGate', () => {
  const at = (path: string, headers: Record<string, string> = {}) =>
    setupPortGate(new Request(`http://192.168.1.50:47818${path}`, { headers }), 47819);
  const page = { 'sec-fetch-mode': 'navigate', accept: 'text/html' };

  it('starts at the phone setup page, and serves it, its files and the certificate', () => {
    expect(at('/', page)?.headers.get('location')).toBe('/phone-setup');
    for (const path of [
      '/phone-setup',
      '/api/network/phone-setup',
      '/network/railtally-home-network.crt',
      '/healthz',
    ]) {
      expect(at(path, page), path).toBeNull();
    }
    expect(at('/assets/index-abc.js')).toBeNull();
  });

  it('moves every other page to the secure port, and refuses the API', () => {
    const moved = at('/c/123/show?x=1', page);
    expect(moved?.status).toBe(302);
    expect(moved?.headers.get('location')).toBe('https://192.168.1.50:47819/c/123/show?x=1');
    for (const path of ['/api/auth/login', '/api/me', '/auth/oidc/start', '/mcp', '/setup']) {
      expect(at(path)?.status, path).toBe(403);
    }
  });

  it('refuses a form posted from a page to the API, and never moves the phone to a strange address', () => {
    expect(at('/api/auth/login', page)?.status).toBe(403);
    expect(at('//api/auth/login')?.status).toBe(403);
    expect(at('/network/other')?.status).toBe(403);
    const elsewhere = setupPortGate(new Request('http://8.8.8.8:47818/c/1', { headers: page }), 47819);
    expect(elsewhere?.status).toBe(403);
  });

  it('without a secure port, other pages are refused rather than moved', () => {
    const res = setupPortGate(new Request('http://192.168.1.50:47818/c/1', { headers: page }), null);
    expect(res?.status).toBe(403);
  });
});

/** An HTTPS request that trusts only RailTally's authority (a phone that installed it). */
function trusting(
  ca: Buffer,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }>(
    (resolve, reject) => {
      const pem = new X509Certificate(ca).toString();
      const req = httpsRequest(
        url,
        {
          method: init.method ?? 'GET',
          headers: init.headers,
          ca: pem,
          // The certificate names this computer's network addresses; the test goes to 127.0.0.1.
          checkServerIdentity: () => undefined,
          agent: false,
        },
        (res) => {
          let text = '';
          res.on('data', (d) => {
            text += d;
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
        },
      );
      req.on('error', reject);
      req.end(init.body);
    },
  );
}

/** A real desktop server with an account and the network switch on. */
async function realDesktop() {
  const config = tempConfig({ desktop: { setupKey: KEY } });
  const server = await startServer(config, { log: silentLogger, seed: null });
  cleanups.push(() => server.close());
  const app = { 'x-railtally-desktop-key': KEY, origin: server.url, 'content-type': 'application/json' };
  const setup = await fetch(`${server.url}/api/setup`, {
    method: 'POST',
    headers: app,
    body: JSON.stringify({ ...SETUP, password: PASSWORD }),
  });
  expect(setup.status).toBe(201);
  const on = await body(
    fetch(`${server.url}/api/admin/network`, { method: 'PUT', headers: app, body: '{"enabled":true}' }),
  );
  expect(on).toMatchObject({ listening: true, error: null });
  return { server, app, on, plain: `http://127.0.0.1:${on.port}`, secure: `https://127.0.0.1:${on.securePort}` };
}

describe('the real server', () => {
  it('a phone gets the certificate over the setup port, then signs in over HTTPS', async () => {
    const r = await realDesktop();
    // The setup port: setup page info and the certificate, but no sign-in.
    const crt = Buffer.from(await (await fetch(`${r.plain}/network/railtally-home-network.crt`)).arrayBuffer());
    const plainLogin = await fetch(`${r.plain}/api/auth/login`, {
      method: 'POST',
      headers: { origin: r.plain, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'ada', password: PASSWORD }),
    });
    expect(plainLogin.status).toBe(403);
    // Trusting that certificate, the secure port works.
    const login = await trusting(crt, `${r.secure}/api/auth/login`, {
      method: 'POST',
      headers: { origin: r.secure, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'ada', password: PASSWORD }),
    });
    expect(login.status).toBe(200);
    // Secure, so the phone never sends it to the plain setup port on the same address.
    expect(String(login.headers['set-cookie'])).toMatch(/railtally_session=[^;]+;.*Secure/);
    const info = JSON.parse((await trusting(crt, `${r.secure}/api/network/phone-setup`)).text);
    expect(info.secure).toBe(true);
    // Without trusting it, HTTPS refuses (what a phone sees before setup).
    await expect(fetch(`${r.secure}/healthz`)).rejects.toThrow();
  });

  it('closes the network ports on Reset, without a restart', async () => {
    const r = await realDesktop();
    const health = () => fetch(`${r.plain}/healthz`).then((x) => x.status);
    expect(await health()).toBe(200);
    const reset = await fetch(`${r.server.url}/api/admin/reset`, {
      method: 'POST',
      headers: r.app,
      body: JSON.stringify({ keepBackups: false, confirm: 'DELETE EVERYTHING' }),
    });
    expect(reset.status).toBe(200);
    await expect(health()).rejects.toThrow();
  });

  it('a reset sent from a phone gets its answer before the ports close', async () => {
    const r = await realDesktop();
    const crt = Buffer.from(await (await fetch(`${r.plain}/network/railtally-home-network.crt`)).arrayBuffer());
    const headers = { origin: r.secure, 'content-type': 'application/json' };
    const login = await trusting(crt, `${r.secure}/api/auth/login`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ username: 'ada', password: PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = (login.headers['set-cookie'] as string[]).map((c) => c.split(';')[0]).join('; ');
    const reset = await trusting(crt, `${r.secure}/api/admin/reset`, {
      method: 'POST',
      headers: { ...headers, cookie },
      body: JSON.stringify({ keepBackups: false, confirm: 'DELETE EVERYTHING' }),
    });
    expect(reset.status).toBe(200);
    // Fresh install: off, and the ports are closed.
    await expect(trusting(crt, `${r.secure}/healthz`)).rejects.toThrow();
  });
});

describe('nodeListen', () => {
  it('draining lets a running request answer, then closes its kept-alive connection', async () => {
    let release: () => void = () => {};
    const slow = new Promise<void>((r) => {
      release = r;
    });
    let arrived: () => void = () => {};
    const inHandler = new Promise<void>((r) => {
      arrived = r;
    });
    const listener = await nodeListen(async () => {
      arrived();
      await slow;
      return new Response('done');
    })(0);
    const agent = new Agent({ keepAlive: true });
    cleanups.push(() => agent.destroy());
    let socketClosed = false;
    const answer = new Promise<string>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: listener.port, path: '/', agent }, (res) => {
        let text = '';
        res.on('data', (d) => {
          text += d;
        });
        res.on('end', () => resolve(text));
      });
      req.on('socket', (sock) =>
        sock.on('close', () => {
          socketClosed = true;
        }),
      );
      req.on('error', reject);
      req.end();
    });
    // Drain once the request is running in the server.
    await inHandler;
    await listener.close(true);
    release();
    expect(await answer).toBe('done');
    await vi.waitFor(() => expect(socketClosed).toBe(true), { timeout: 3000 });
  });
});

describe('nodeListen certificates by name', () => {
  it('a phone asking for the Tailscale name gets that certificate; by IP address, the main one', async () => {
    const { cert: tsCert, key: tsKey } = selfSigned('pc.tail1.ts.net');
    const main = issueServerCertificate(AUTHORITY, ['192.168.1.50']);
    const listener = await nodeListen(() => new Response('ok'))(0, { certificate: main });
    cleanups.push(() => listener.close());
    listener.setNamedCertificate?.('pc.tail1.ts.net', { cert: tsCert, key: tsKey });
    const peer = (servername?: string) =>
      new Promise<string>((resolve, reject) => {
        const s = tlsConnect({ port: listener.port, host: '127.0.0.1', servername, rejectUnauthorized: false }, () => {
          resolve(s.getPeerX509Certificate()?.subject ?? '');
          s.end();
        });
        s.on('error', reject);
      });
    expect(await peer('pc.tail1.ts.net')).toMatch(/pc.tail1.ts.net/);
    expect(await peer()).toMatch(/CN=RailTally$/);
  });
});

/** A throwaway certificate for a name, standing in for Tailscale's. */
function selfSigned(name: string) {
  const { pki } = forge;
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  const key = pki.privateKeyFromPem(privateKey) as forge.pki.rsa.PrivateKey;
  const cert = pki.createCertificate();
  cert.publicKey = pki.setRsaPublicKey(key.n, key.e);
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date(Date.now() - 86_400_000);
  cert.validity.notAfter = new Date(Date.now() + 86_400_000);
  cert.setSubject([{ name: 'commonName', value: name }]);
  cert.setIssuer([{ name: 'commonName', value: name }]);
  cert.sign(key, forge.md.sha256.create());
  return { cert: pki.certificateToPem(cert), key: privateKey };
}
