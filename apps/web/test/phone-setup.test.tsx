// @vitest-environment jsdom
// The phone setup page (desktop app's "Serve to my network", roadmap 5.2): download the
// certificate, trust it (steps for the device), open the secure address.

import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhoneSetupPage } from '../src/pages/PhoneSetupPage.tsx';
import { renderApp } from './render.tsx';

const INFO = {
  secureUrl: 'https://192.168.1.50:47819',
  secure: false,
  certificateName: 'RailTally home network ABC123',
  tailscaleUrl: null,
};

const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

const asDevice = (userAgent: string) => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);

afterEach(() => vi.restoreAllMocks());

describe('Phone setup page', () => {
  it('walks an iPhone through the certificate, then to the secure address', async () => {
    asDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply(INFO)),
    );
    renderApp(<PhoneSetupPage />);
    const download = await screen.findByRole('link', { name: 'Download the certificate' });
    expect(download.getAttribute('href')).toBe('/network/railtally-home-network.crt');
    expect(screen.getByText(/RailTally home network ABC123/)).toBeTruthy();
    expect(screen.getByText(/Certificate Trust Settings/)).toBeTruthy();
    // The fingerprint is checked against the computer's screen, never one this page shows.
    expect(
      screen.getByText(/compare its SHA-256 fingerprint with the one RailTally shows on your computer/),
    ).toBeTruthy();
    const open = screen.getByRole('link', { name: 'Open RailTally securely' });
    expect(open.getAttribute('href')).toBe('https://192.168.1.50:47819');
  });

  it('shows Android steps on an Android phone, and others on request', async () => {
    asDevice('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply(INFO)),
    );
    renderApp(<PhoneSetupPage />);
    expect((await screen.findAllByText(/Encryption & credentials/)).length).toBeGreaterThan(0);
    expect(screen.getByText(/Trusted credentials → User/)).toBeTruthy();
    fireEvent.click(screen.getByText('Computer'));
    expect(await screen.findByText(/Trusted Root Certification Authorities/)).toBeTruthy();
  });

  it('on the tailnet, offers the Tailscale address with nothing to set up', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ ...INFO, tailscaleUrl: 'https://pc.tail1.ts.net:47819' })),
    );
    renderApp(<PhoneSetupPage />);
    const open = await screen.findByRole('link', { name: 'Open RailTally over Tailscale' });
    expect(open.getAttribute('href')).toBe('https://pc.tail1.ts.net:47819');
  });

  it('on the secure address, says the phone is ready', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ ...INFO, secure: true })),
    );
    renderApp(<PhoneSetupPage />);
    expect(await screen.findByText('This phone is ready')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open RailTally' }).getAttribute('href')).toBe('/');
  });

  it('says what to do while the computer is not serving the network', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ error: 'not_found' }, 404)),
    );
    renderApp(<PhoneSetupPage />);
    expect(await screen.findByText(/only works while RailTally on your computer serves your network/)).toBeTruthy();
  });
});
