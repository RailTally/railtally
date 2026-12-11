// Desktop app "Serve to my network" (roadmap 5.2, data-model §13 2026-12-10): a second port for
// phones and other computers at home. Devices on the network always sign in, reach it only by IP
// address, and only the app's own window can turn it on or off.

import { Agent, request as httpRequest } from 'node:http';
import { getInstallSetting } from '@railtally/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { silentLogger } from '../src/logger.ts';
import {
  createNetworkServe,
  type Listen,
  lanAddresses,
  nodeListen,
  onHomeNetwork,
  PREFERRED_NETWORK_PORT,
} from '../src/network.ts';
import { startServer } from '../src/server.ts';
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
  const listen: Listen = async (port) => {
    if (taken.includes(port)) throw new Error(`listen EADDRINUSE: address already in use 0.0.0.0:${port}`);
    const got = port === 0 ? 50000 + open.size : port;
    open.add(got);
    return { port: got, close: async () => void open.delete(got) };
  };
  return { listen, open };
}

const fakeAddresses = (port: number) => [
  { address: '192.168.1.50', adapter: 'Wi-Fi', url: `http://192.168.1.50:${port}` },
];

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
    const list = lanAddresses(47818, {
      'vEthernet (WSL)': [nic('172.20.16.1')],
      Tailscale: [nic('100.101.102.103')],
      'Wi-Fi': [nic('192.168.1.50'), nic('fe80::1', { family: 'IPv6' })],
      'Loopback Pseudo-Interface 1': [nic('127.0.0.1', { internal: true })],
      Ethernet: [nic('169.254.10.2'), nic('10.0.0.8')],
      // biome-ignore lint/suspicious/noExplicitAny: os.networkInterfaces() shape, partly filled in
    } as any);
    expect(list.map((a) => a.address)).toEqual(['192.168.1.50', '10.0.0.8', '100.101.102.103', '172.20.16.1']);
    expect(list[0]).toEqual({ address: '192.168.1.50', adapter: 'Wi-Fi', url: 'http://192.168.1.50:47818' });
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
    expect(on.addresses[0]?.url).toBe(`http://192.168.1.50:${PREFERRED_NETWORK_PORT}`);
    expect(getInstallSetting(db, 'desktop.network')).toEqual({ enabled: true, port: PREFERRED_NETWORK_PORT });
    const off = await net.set(db, false);
    expect(off).toMatchObject({ enabled: false, listening: false, port: null, addresses: [] });
    expect(fake.open.size).toBe(0);
    // The port is kept for next time, so the phone's bookmark still works.
    expect(getInstallSetting(db, 'desktop.network')).toEqual({ enabled: false, port: PREFERRED_NETWORK_PORT });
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
  const network = createNetworkServe({ listen: fake.listen, log: silent, addresses: fakeAddresses });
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
      addresses: [{ url: `http://192.168.1.50:${PREFERRED_NETWORK_PORT}` }],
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

describe('the real server', () => {
  it('closes the network port on Reset, without a restart', async () => {
    const config = tempConfig({ desktop: { setupKey: KEY } });
    const server = await startServer(config, { log: silentLogger, seed: null });
    cleanups.push(() => server.close());
    const origin = server.url;
    const app = { 'x-railtally-desktop-key': KEY, origin, 'content-type': 'application/json' };
    const setup = await fetch(`${server.url}/api/setup`, {
      method: 'POST',
      headers: app,
      body: JSON.stringify({ ...SETUP, password: PASSWORD }),
    });
    expect(setup.status).toBe(201);
    const on = await body(
      fetch(`${server.url}/api/admin/network`, { method: 'PUT', headers: app, body: '{"enabled":true}' }),
    );
    expect(on.listening).toBe(true);
    const networkHealth = () => fetch(`http://127.0.0.1:${on.port}/healthz`).then((r) => r.status);
    expect(await networkHealth()).toBe(200);

    const reset = await fetch(`${server.url}/api/admin/reset`, {
      method: 'POST',
      headers: app,
      body: JSON.stringify({ keepBackups: false, confirm: 'DELETE EVERYTHING' }),
    });
    expect(reset.status).toBe(200);
    await expect(networkHealth()).rejects.toThrow();
  });

  it('a reset sent from a phone gets its answer before the port closes', async () => {
    const config = tempConfig({ desktop: { setupKey: KEY } });
    const server = await startServer(config, { log: silentLogger, seed: null });
    cleanups.push(() => server.close());
    const app = { 'x-railtally-desktop-key': KEY, origin: server.url, 'content-type': 'application/json' };
    await fetch(`${server.url}/api/setup`, {
      method: 'POST',
      headers: app,
      body: JSON.stringify({ ...SETUP, password: PASSWORD }),
    });
    const on = await body(
      fetch(`${server.url}/api/admin/network`, { method: 'PUT', headers: app, body: '{"enabled":true}' }),
    );
    const phone = `http://127.0.0.1:${on.port}`;
    const login = await fetch(`${phone}/api/auth/login`, {
      method: 'POST',
      headers: { origin: phone, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'ada', password: PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = cookieHeader(cookiesFrom(login));
    const reset = await fetch(`${phone}/api/admin/reset`, {
      method: 'POST',
      headers: { origin: phone, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ keepBackups: false, confirm: 'DELETE EVERYTHING' }),
    });
    expect(reset.status).toBe(200);
    // Fresh install: off, and the port is closed.
    await expect(fetch(`${phone}/healthz`)).rejects.toThrow();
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
