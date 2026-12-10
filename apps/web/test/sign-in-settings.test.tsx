// @vitest-environment jsdom
// Settings → Admin → Sign-in (data-model §13 2026-12-10): environment-set parts show locked,
// single sign-on can't be offered before a test, and new details turn it off until retested.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SignInSettings } from '../src/components/SignInSettings.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

const BASE = {
  fromEnv: { methods: false, sessionDays: false },
  password: true,
  sessionDays: 30,
  envProviders: [],
  proxySignIn: false,
  sso: null,
  callbackUrl: 'http://localhost:8080/auth/oidc/callback',
  openAs: null,
  openAsScope: 'network',
  openAsAvailable: true,
};
const SSO = {
  name: 'Home login',
  issuer: 'https://auth.example',
  clientId: 'railtally',
  hasSecret: true,
  publicClient: false,
  scopes: 'openid profile email',
  enabled: true,
  tested: true,
};

describe('the Sign-in settings panel', () => {
  it('shows environment-set methods locked, with what is on', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        json({ ...BASE, fromEnv: { methods: true, sessionDays: true }, envProviders: ['Authelia'], proxySignIn: true }),
      ),
    );
    renderApp(<SignInSettings />);
    expect(await screen.findByText(/set by this server's environment variables/)).toBeTruthy();
    expect(screen.getByText('On now: Passwords, Authelia, Sign-in through the reverse proxy')).toBeTruthy();
    expect(screen.queryByLabelText('Password sign-in')).toBeNull();
    expect(screen.getByLabelText('Stay signed in for')).toHaveProperty('disabled', true);
    expect(screen.queryByText('Set up single sign-on')).toBeNull();
  });

  it("won't offer single sign-on before a test", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json({ ...BASE, sso: { ...SSO, enabled: false, tested: false } })),
    );
    renderApp(<SignInSettings />);
    expect(await screen.findByText('Not tested yet')).toBeTruthy();
    expect(screen.getByRole('switch', { name: /Offer single sign-on/ })).toHaveProperty('disabled', true);
    expect(screen.getByText('Test sign-in first.')).toBeTruthy();
  });

  it('turns single sign-on off when its details change, and wants the secret again for a new provider', async () => {
    const fetch = vi.fn((_url: string, init?: RequestInit) => json({ ...BASE, sso: SSO, sent: init?.body }));
    vi.stubGlobal('fetch', fetch);
    renderApp(<SignInSettings />);
    const issuer = await screen.findByLabelText('Issuer URL');
    fireEvent.change(issuer, { target: { value: 'https://new.example' } });
    expect(screen.getByText(/turns single sign-on off until you test them again/)).toBeTruthy();
    // Unsaved details can't be tested.
    expect(screen.getByRole('button', { name: 'Test sign-in' })).toHaveProperty('disabled', true);
    // The saved secret belongs to the old provider: it isn't offered for the new one.
    expect(screen.getByRole('button', { name: 'Save details' })).toHaveProperty('disabled', true);
    // The same provider's discovery address is the same issuer to the server: no change, no new test.
    fireEvent.change(issuer, { target: { value: 'https://auth.example/.well-known/openid-configuration' } });
    expect(screen.queryByText(/turns single sign-on off/)).toBeNull();
    // With a new button name it saves, keeping the secret and single sign-on on.
    fireEvent.change(screen.getByLabelText('Button name'), { target: { value: 'Home' } });
    expect(screen.getByRole('button', { name: 'Save details' })).toHaveProperty('disabled', false);
    fireEvent.change(screen.getByLabelText('Button name'), { target: { value: 'Home login' } });
    fireEvent.change(issuer, { target: { value: 'https://new.example' } });
    fireEvent.change(screen.getByLabelText('Client secret'), { target: { value: 'new-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(fetch.mock.calls.some(([, i]) => i?.method === 'PUT')).toBe(true));
    const sent = JSON.parse(String(fetch.mock.calls.find(([, i]) => i?.method === 'PUT')?.[1]?.body));
    expect(sent).toEqual({
      sso: {
        name: 'Home login',
        issuer: 'https://new.example',
        clientId: 'railtally',
        clientSecret: 'new-secret',
        publicClient: false,
      },
      ssoEnabled: false,
    });
  });

  it('open without signing in: warns on a server, and needs an account before it can be turned on', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.includes('/api/admin/accounts')
          ? json({ accounts: [{ id: 'u1', displayName: 'Ada', disabledAt: null }] })
          : json(BASE),
      ),
    );
    renderApp(<SignInSettings />);
    expect(
      await screen.findByText(/Never turn this on for a server that can be reached from the internet/),
    ).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Open without signing in' })).toHaveProperty('disabled', true);
  });

  it('open without signing in: the desktop app says it is its window only, and turns off', async () => {
    const fetch = vi.fn((url: string, _init?: RequestInit) =>
      url.includes('/api/admin/accounts')
        ? json({ accounts: [{ id: 'u1', displayName: 'Ada', disabledAt: null }] })
        : json({ ...BASE, openAsScope: 'app', openAs: { userId: 'u1', displayName: 'Ada' } }),
    );
    vi.stubGlobal('fetch', fetch);
    renderApp(<SignInSettings />);
    expect(await screen.findByText(/only applies in the desktop app's window/)).toBeTruthy();
    expect(screen.queryByText(/Never turn this on/)).toBeNull();
    const toggle = screen.getByRole('switch', { name: 'Open without signing in' });
    expect(toggle).toHaveProperty('checked', true);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(fetch.mock.calls.some(([u, i]) => u === '/api/admin/sign-in' && i?.body === '{"openAs":null}')).toBe(true),
    );
  });
});
