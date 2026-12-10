// Desktop app: "Serve to my network" (roadmap 5.2, data-model §13 2026-12-10). The app's own
// window keeps using the server's loopback address; when this is on, the same app also answers
// on a second port on every network address of this computer, for phones and other computers at
// home. Devices on the network always sign in: opening without signing in needs the app window's
// per-start key, which only that window has. Plain HTTP for now (HTTPS is the next step).

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { serve } from '@hono/node-server';
import { getInstallSetting, setInstallSetting } from '@railtally/core';
import type { Db } from '@railtally/db';
import type { Logger } from './logger.ts';

/** A port next to the desktop app's own (47817); another is picked if it's taken. */
export const PREFERRED_NETWORK_PORT = 47818;

export interface NetworkAddress {
  /** IPv4 address of this computer on one of its networks. */
  address: string;
  /** The network adapter's name, as Windows shows it ("Wi-Fi", "Ethernet"). */
  adapter: string;
  url: string;
}

export interface NetworkStatus {
  enabled: boolean;
  /** Listening now (false while off, or when starting it failed). */
  listening: boolean;
  port: number | null;
  /** Where a phone can open it, best guess first. Empty while off. */
  addresses: NetworkAddress[];
  /** Why it isn't listening although it's on (the port couldn't be opened). */
  error: string | null;
}

export interface Listener {
  port: number;
  close: () => Promise<void>;
}

/** Opens a port on every network address. `port` 0 = any free one. */
export type Listen = (port: number) => Promise<Listener>;

export interface NetworkServe {
  status: () => NetworkStatus;
  /** Turns it on or off, saves the choice (and the port it got), and returns the new status. */
  set: (db: Db, enabled: boolean) => Promise<NetworkStatus>;
  /** At start: on again if it was on. */
  resume: (db: Db) => Promise<void>;
  close: () => Promise<void>;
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
 * This computer's IPv4 addresses a phone could use, best guess first: no loopback, no link-local
 * 169.254.x.x (a network with no router), virtual adapters last.
 */
export function lanAddresses(port: number, interfaces = networkInterfaces()): NetworkAddress[] {
  const found: (NetworkAddress & { rank: number })[] = [];
  for (const [adapter, list] of Object.entries(interfaces)) {
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal || i.address.startsWith('169.254.')) continue;
      found.push({ address: i.address, adapter, url: `http://${i.address}:${port}`, rank: rank(i.address, adapter) });
    }
  }
  return found
    .sort((x, y) => x.rank - y.rank || x.address.localeCompare(y.address, 'en', { numeric: true }))
    .map(({ rank: _, ...a }) => a);
}

/** The real listener: the same app, on all IPv4 addresses. */
export function nodeListen(fetch: Parameters<typeof serve>[0]['fetch']): Listen {
  return (port) =>
    new Promise<Listener>((resolve, reject) => {
      const s = serve({ fetch, hostname: '0.0.0.0', port }, () => {
        s.off('error', reject);
        const server = s as Server;
        resolve({
          port: (server.address() as AddressInfo).port,
          close: () =>
            new Promise<void>((done) => {
              server.close(() => done());
              server.closeAllConnections();
            }),
        });
      });
      s.once('error', reject);
    });
}

export function createNetworkServe(opts: {
  listen: Listen;
  log: Logger;
  /** Network addresses (tests pass their own). */
  addresses?: (port: number) => NetworkAddress[];
}): NetworkServe {
  const addresses = opts.addresses ?? ((port: number) => lanAddresses(port));
  let enabled = false;
  let listener: Listener | null = null;
  let error: string | null = null;
  // One change at a time: a quick on/off/on can't leave two listeners.
  let queue: Promise<unknown> = Promise.resolve();

  const status = (): NetworkStatus => ({
    enabled,
    listening: listener !== null,
    port: listener?.port ?? null,
    addresses: listener ? addresses(listener.port) : [],
    error,
  });

  const stop = async () => {
    const running = listener;
    listener = null;
    if (running) {
      await running.close();
      opts.log.info('Stopped serving RailTally to the network.');
    }
  };

  /** Opens the kept port, or the preferred one, or any free one; saves the one it got. */
  const start = async (db: Db, kept: number | null) => {
    error = null;
    for (const port of [kept ?? PREFERRED_NETWORK_PORT, 0]) {
      try {
        listener = await opts.listen(port);
        break;
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }
    if (!listener) {
      opts.log.error(`Serving RailTally to the network failed: ${error}`);
      return;
    }
    error = null;
    if (listener.port !== kept) setInstallSetting(db, 'desktop.network', { enabled: true, port: listener.port });
    opts.log.info(`Serving RailTally to the network on port ${listener.port}.`);
  };

  const run = <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  };

  return {
    status,
    set: (db, on) =>
      run(async () => {
        const saved = getInstallSetting(db, 'desktop.network');
        await stop();
        enabled = on;
        error = null;
        setInstallSetting(db, 'desktop.network', { enabled: on, port: saved.port });
        if (on) await start(db, saved.port);
        return status();
      }),
    resume: (db) =>
      run(async () => {
        const saved = getInstallSetting(db, 'desktop.network');
        if (!saved.enabled || listener) return;
        enabled = true;
        await start(db, saved.port);
      }),
    close: () =>
      run(async () => {
        await stop();
      }),
  };
}
