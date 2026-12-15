// @vitest-environment jsdom
// Accessibility quick wins (web design audit, Batch B, 2026-12-12): each page has its own tab
// title and a page change is read out (WD-1), Track lots open by keyboard (WD-6), a "Skip to main
// content" link (WD-16), toasts that keep off the phone's tab bar (WD-23).

import { notifications } from '@mantine/notifications';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { Link, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { Toasts } from '../src/components/AppChrome.tsx';
import { announceFirstPage, RouteAnnouncer } from '../src/components/RouteAnnouncer.tsx';
import { Shell } from '../src/components/Shell.tsx';
import { usePageTitle } from '../src/lib/page-title.ts';
import { TrackPage } from '../src/pages/TrackPage.tsx';
import { renderApp } from './render.tsx';

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

function Loading() {
  usePageTitle(null);
  return null;
}

/** A detail page whose name arrives after a slow request. */
function SlowPage() {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setName('Order #4502218'), 900);
    return () => clearTimeout(timer);
  }, []);
  usePageTitle(name);
  return null;
}

function Page({ title, to }: { title: string; to: string }) {
  usePageTitle(title);
  return <Link to={to}>{`go ${to}`}</Link>;
}

describe('page titles', () => {
  it('names the tab after the page and reads the new page out after moving', async () => {
    renderApp(
      <>
        <RouteAnnouncer />
        <Routes>
          <Route path="/" element={<Page title="Items" to="/orders" />} />
          <Route path="/orders" element={<Page title="Orders" to="/" />} />
        </Routes>
      </>,
    );
    expect(document.title).toBe('Items · RailTally');
    const status = screen.getByRole('status');
    // The first page isn't announced: the screen reader reads the title on load.
    expect(status.textContent).toBe('');

    fireEvent.click(screen.getByText('go /orders'));
    expect(document.title).toBe('Orders · RailTally');
    await waitFor(() => expect(status.textContent).toBe('Orders · RailTally'));
  });

  it('waits for a slow page to name itself before reading it out', async () => {
    renderApp(
      <>
        <RouteAnnouncer />
        <Routes>
          <Route path="/" element={<Page title="Orders" to="/orders/1" />} />
          <Route path="/orders/1" element={<SlowPage />} />
        </Routes>
      </>,
    );
    const status = screen.getByRole('status');
    fireEvent.click(screen.getByText('go /orders/1'));
    expect(document.title).toBe('RailTally');
    // Past the short wait, still loading: nothing read out yet (Codex review, 2026-12-12).
    await new Promise((r) => setTimeout(r, 700));
    expect(status.textContent).toBe('');
    await waitFor(() => expect(status.textContent).toBe('Order #4502218 · RailTally'), { timeout: 3000 });
  });

  it('reads out a page change that keeps the same title', async () => {
    renderApp(
      <>
        <RouteAnnouncer />
        <Routes>
          <Route path="/c/:collectionId/items" element={<Page title="All items" to="/c/two/items" />} />
          <Route path="*" element={<Page title="Home" to="/c/one/items" />} />
        </Routes>
      </>,
    );
    fireEvent.click(screen.getByText('go /c/one/items'));
    const status = screen.getByRole('status');
    await waitFor(() => expect(status.textContent).toBe('All items · RailTally'));
    // Another collection: the same page stays, with the same title (Codex review, 2026-12-12).
    fireEvent.click(screen.getByText('go /c/two/items'));
    expect(status.textContent).toBe('');
    await waitFor(() => expect(status.textContent).toBe('All items · RailTally'));
  });

  it('reads out the first page after signing in, not the sign-in title left behind', async () => {
    // The sign-in screen named the tab and asked for the next first page to be read out.
    document.title = 'Sign in · RailTally';
    announceFirstPage();
    renderApp(
      <>
        <RouteAnnouncer />
        <Routes>
          <Route path="/" element={<SlowPage />} />
        </Routes>
      </>,
    );
    const status = screen.getByRole('status');
    await new Promise((r) => setTimeout(r, 700));
    expect(status.textContent).toBe('');
    await waitFor(() => expect(status.textContent).toBe('Order #4502218 · RailTally'), { timeout: 3000 });
  });

  it('shows just RailTally while the page has no name yet', () => {
    renderApp(<Loading />);
    expect(document.title).toBe('RailTally');
  });

  it('gives the Track page its title', () => {
    renderApp(<TrackPage />);
    expect(document.title).toBe('Track · RailTally');
  });
});

describe('Track lots by keyboard', () => {
  it('has a button in the name cell that opens the lot', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/track') && !url.includes('/items/'))
          return json({
            lots: [
              {
                itemId: 'lot1',
                name: 'Unitrack 248mm straight',
                catalogNumber: '20-000',
                piecesPerPack: 4,
                varietyPack: false,
                buckets: { sealed: 0, used_pack: 0, loose: 0, on_layout: 0 },
                forSalePieces: 0,
                totalPieces: 0,
              },
            ],
          });
        return new Promise<Response>(() => undefined);
      }),
    );
    renderApp(<TrackPage />);
    const button = await screen.findByRole('button', { name: 'Unitrack 248mm straight' });
    fireEvent.click(button);
    expect(await screen.findByRole('dialog', { name: 'Unitrack 248mm straight' })).toBeTruthy();
  });
});

describe('skip link', () => {
  it('moves focus to the page content', () => {
    renderApp(<Shell user={{ id: 'u1', displayName: 'Sam', email: null }} />);
    const skip = screen.getByRole('link', { name: 'Skip to main content' });
    fireEvent.click(skip);
    const main = document.getElementById('main-content');
    expect(main?.tagName).toBe('MAIN');
    expect(document.activeElement).toBe(main);
  });
});

describe('toasts', () => {
  it('show at the top on phones, clear of the tab bar', async () => {
    renderApp(<Toasts />);
    act(() => {
      notifications.show({ message: 'Saved' });
    });
    // renderApp has its own toast container (Mantine's default, bottom right) beside ours.
    const shown = await screen.findAllByText('Saved');
    const positions = shown.map((el) => el.closest('[data-position]')?.getAttribute('data-position'));
    expect(positions).toContain('top-center');
  });
});
