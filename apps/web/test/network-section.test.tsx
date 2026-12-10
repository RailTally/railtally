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
  addresses: [],
  error: null,
  canChange: true,
  hasPassword: true,
};
const ON = {
  ...OFF,
  enabled: true,
  listening: true,
  port: 47818,
  addresses: [
    { address: '192.168.1.50', adapter: 'Wi-Fi', url: 'http://192.168.1.50:47818' },
    { address: '10.0.0.8', adapter: 'Ethernet', url: 'http://10.0.0.8:47818' },
  ],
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
    expect(await screen.findByText('http://192.168.1.50:47818')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'QR code for http://192.168.1.50:47818' })).toBeTruthy();
    expect(screen.getByText('http://10.0.0.8:47818')).toBeTruthy();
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
