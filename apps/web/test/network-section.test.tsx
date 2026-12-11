// @vitest-environment jsdom
// Settings → Admin → Phones and other devices (desktop app, roadmap 5.2): the switch, the
// password it needs first, and the address to open on a phone once it's on.

import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NetworkSection } from '../src/components/NetworkSection.tsx';
import { renderApp } from './render.tsx';

const OFF = {
  enabled: false,
  listening: false,
  port: null,
  securePort: null,
  addresses: [],
  certificate: null,
  error: null,
  tailscale: {
    installed: false,
    running: false,
    httpsEnabled: false,
    enabled: false,
    name: null,
    url: null,
    pending: false,
    problem: null,
    error: null,
  },
  canChange: true,
  hasPassword: true,
};
const ON = {
  ...OFF,
  enabled: true,
  listening: true,
  port: 47818,
  securePort: 47819,
  addresses: [
    {
      address: '192.168.1.50',
      adapter: 'Wi-Fi',
      url: 'http://192.168.1.50:47818/phone-setup',
      secureUrl: 'https://192.168.1.50:47819',
    },
    {
      address: '10.0.0.8',
      adapter: 'Ethernet',
      url: 'http://10.0.0.8:47818/phone-setup',
      secureUrl: 'https://10.0.0.8:47819',
    },
  ],
  certificate: { name: 'RailTally home network ABC123', fingerprint: 'AA:BB:CC', fingerprintSha1: 'DD:EE' },
};

const reply = (data: unknown) =>
  new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });

describe('Phones and other devices', () => {
  it('turns on and shows the address as a QR code and as text', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => reply(init?.method === 'PUT' ? ON : OFF));
    vi.stubGlobal('fetch', fetchMock);
    renderApp(<NetworkSection />);
    const toggle = await screen.findByRole('switch', { name: 'Serve to my network' });
    fireEvent.click(toggle);
    expect(await screen.findByText('http://192.168.1.50:47818/phone-setup')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'QR code for http://192.168.1.50:47818/phone-setup' })).toBeTruthy();
    expect(screen.getByText('http://10.0.0.8:47818/phone-setup')).toBeTruthy();
    // Where the phone ends up, and the certificate it trusts.
    expect(screen.getByText('https://192.168.1.50:47819')).toBeTruthy();
    expect(screen.getByText(/RailTally home network ABC123/)).toBeTruthy();
    expect(screen.getByText('AA:BB:CC')).toBeTruthy();
    expect(screen.getByText('DD:EE')).toBeTruthy();
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({ enabled: true });
  });

  it('asks for a password first, with the switch off and disabled', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ ...OFF, hasPassword: false })),
    );
    renderApp(<NetworkSection />);
    expect(await screen.findByText('Add a password first')).toBeTruthy();
    expect((screen.getByRole('switch', { name: 'Serve to my network' }) as HTMLInputElement).disabled).toBe(true);
  });

  it('says when only the secure port could not be opened', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ ...ON, securePort: null })),
    );
    renderApp(<NetworkSection />);
    expect(await screen.findByText(/couldn't open its secure port/)).toBeTruthy();
  });

  it('offers Tailscale when it is there with HTTPS on, and shows its address once on', async () => {
    const ts = { ...ON.tailscale, installed: true, running: true, httpsEnabled: true, name: 'pc.tail1.ts.net' };
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      reply(
        init?.method === 'PUT'
          ? { ...ON, tailscale: { ...ts, enabled: true, url: 'https://pc.tail1.ts.net:47819' } }
          : { ...ON, tailscale: ts },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderApp(<NetworkSection />);
    const toggle = await screen.findByRole('switch', { name: /Use Tailscale/ });
    expect(screen.getByText(/pc.tail1.ts.net/)).toBeTruthy();
    expect(screen.getByText(/public certificate logs/)).toBeTruthy();
    fireEvent.click(toggle);
    expect(await screen.findByText('https://pc.tail1.ts.net:47819')).toBeTruthy();
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({ tailscale: true });
  });

  it('tells how to turn on HTTPS when the tailnet has it off', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ ...ON, tailscale: { ...ON.tailscale, installed: true, running: true } })),
    );
    renderApp(<NetworkSection />);
    expect(await screen.findByText(/turn on HTTPS certificates for your tailnet/)).toBeTruthy();
    expect(screen.queryByRole('switch', { name: /Tailscale/ })).toBeNull();
  });

  it('keeps the switch once on, so it can be turned off while Tailscale is disconnected', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        reply({ ...ON, tailscale: { ...ON.tailscale, installed: true, enabled: true, problem: 'not_connected' } }),
      ),
    );
    renderApp(<NetworkSection />);
    expect(await screen.findByRole('switch', { name: /Use Tailscale/ })).toBeTruthy();
    expect(screen.getByText(/installed on this computer but not connected/)).toBeTruthy();
  });

  it('still offers the switch after Tailscale was uninstalled, while it is on', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ ...ON, tailscale: { ...ON.tailscale, installed: false, enabled: true } })),
    );
    renderApp(<NetworkSection />);
    expect(await screen.findByRole('switch', { name: /Use Tailscale/ })).toBeTruthy();
  });

  it('says when the port could not be opened', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ ...OFF, enabled: true, error: 'listen EACCES' })),
    );
    renderApp(<NetworkSection />);
    expect(await screen.findByText("RailTally couldn't open its network port")).toBeTruthy();
    expect(screen.getByText(/listen EACCES/)).toBeTruthy();
  });
});
