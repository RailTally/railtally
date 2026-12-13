// @vitest-environment jsdom
// Update check (5.8b): administrators see "x.y.z is available" under the version in the sidebar.

import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UpdateNotice, type UpdateStatus } from '../src/components/UpdateNotice.tsx';
import { renderApp } from './render.tsx';

const URL = 'https://github.com/RailTally/railtally/releases/tag/v0.7.0';

const answer = (status: UpdateStatus) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(status), { headers: { 'content-type': 'application/json' } })),
  );

describe('the update notice', () => {
  it('links an administrator to the newer release', async () => {
    answer({
      enabled: true,
      current: '0.6.1',
      latest: { version: '0.7.0', url: URL, kind: 'minor' },
      checkedAt: 1,
      checking: false,
    });
    renderApp(<UpdateNotice isAdmin />);
    const link = await screen.findByRole('link', { name: '0.7.0 is available' });
    expect(link.getAttribute('href')).toBe(URL);
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('tells the Windows app to run the new installer, not change a Docker tag', async () => {
    answer({
      enabled: true,
      current: '0.6.1',
      latest: { version: '0.7.0', url: URL, kind: 'minor' },
      checkedAt: 1,
      checking: false,
    });
    renderApp(<UpdateNotice isAdmin desktopApp />);
    const link = await screen.findByRole('link', { name: '0.7.0 is available' });
    // The tooltip sits on the row around the link.
    fireEvent.mouseEnter(link.parentElement as HTMLElement);
    expect(await screen.findByRole('tooltip')).toBeTruthy();
    expect(screen.getAllByText(/RailTally-Setup-0\.7\.0\.exe/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Docker/)).toBeNull();
  });

  it('gives keyboard and screen reader users the hint too', async () => {
    answer({
      enabled: true,
      current: '0.6.1',
      latest: { version: '0.7.0', url: URL, kind: 'minor' },
      checkedAt: 1,
      checking: false,
    });
    renderApp(<UpdateNotice isAdmin desktopApp />);
    const link = await screen.findByRole('link', { name: '0.7.0 is available' });
    const described = document.getElementById(link.getAttribute('aria-describedby') ?? '');
    expect(described?.textContent).toMatch(/RailTally-Setup-0\.7\.0\.exe/);
    fireEvent.focus(link);
    expect(await screen.findByRole('tooltip')).toBeTruthy();
  });

  it('shows nothing when no newer release is known', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ enabled: true, current: '0.6.1', latest: null, checkedAt: 1, checking: false }), {
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderApp(<UpdateNotice isAdmin />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('never asks the server for people who are not administrators', () => {
    renderApp(<UpdateNotice isAdmin={false} />);
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
