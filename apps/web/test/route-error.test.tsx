// @vitest-environment jsdom
// Pages load their own file on first use (React audit RP-1, 2026-12-12). A tab left open over
// a server update can ask for a file the update replaced: RouteError reloads once for it, and
// shows the plain load error for anything else.

import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMissingFile, page, RouteError } from '../src/components/RouteError.tsx';
import '../src/i18n/index.ts';
import { theme } from '../src/theme.ts';
import './render.tsx';

function Broken({ error }: { error: Error }): never {
  throw error;
}

function renderFailing(error: Error) {
  const router = createMemoryRouter([{ path: '/', element: <Broken error={error} />, errorElement: <RouteError /> }]);
  return render(
    <MantineProvider theme={theme}>
      <RouterProvider router={router} />
    </MantineProvider>,
  );
}

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('RouteError', () => {
  it('recognises a missing page file in Chrome, Firefox and Safari wording', () => {
    expect(isMissingFile(new TypeError('Failed to fetch dynamically imported module: /assets/TrackPage-x.js'))).toBe(
      true,
    );
    expect(isMissingFile(new TypeError('error loading dynamically imported module'))).toBe(true);
    expect(isMissingFile(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isMissingFile(new Error('Cannot read properties of undefined'))).toBe(false);
  });

  it('reloads once for a missing page file, then shows the error', () => {
    const reload = vi.fn();
    vi.spyOn(page, 'reload').mockImplementation(reload);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const missing = new TypeError('Failed to fetch dynamically imported module: /assets/TrackPage-x.js');
    const first = renderFailing(missing);
    expect(reload).toHaveBeenCalledTimes(1);
    first.unmount();
    renderFailing(missing);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert').textContent).toContain("This couldn't be loaded");
  });

  it('shows any other error with Try again instead of reloading', () => {
    const reload = vi.fn();
    vi.spyOn(page, 'reload').mockImplementation(reload);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderFailing(new Error('boom'));
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText('Try again')).toBeTruthy();
    // A fault in the page isn't a network outage (Antigravity P3).
    expect(screen.getByRole('alert').textContent).toContain('Something went wrong on this page');
    expect(screen.getByRole('alert').textContent).not.toContain('Could not reach RailTally');
  });

  it('shows the error with Try again when the browser blocks storage', () => {
    const reload = vi.fn();
    vi.spyOn(page, 'reload').mockImplementation(reload);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    renderFailing(new TypeError('Failed to fetch dynamically imported module: /assets/TrackPage-x.js'));
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText('Try again')).toBeTruthy();
  });
});
