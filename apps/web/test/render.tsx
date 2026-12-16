// Renders a component the way the app does (Mantine, translations, router, queries) for
// component tests. Test files that use it start with `// @vitest-environment jsdom`.

import { MantineProvider } from '@mantine/core';
import { Notifications, notifications } from '@mantine/notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, vi } from 'vitest';
import '../src/i18n/index.ts';
import { theme } from '../src/theme.ts';

// jsdom lacks these browser features that Mantine uses.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
if (!('fonts' in document)) {
  // Mantine's autosize textarea listens for web fonts loading.
  Object.defineProperty(document, 'fonts', { value: new EventTarget(), configurable: true });
}
if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// Components may load settings in the background; in tests those requests never answer.
// Stubbed afresh for every test, so a file that restores globals still gets the stub back
// and call counts don't carry over from one test to the next.
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => undefined)),
  );
});

afterEach(() => {
  cleanup();
  notifications.clean();
});

/**
 * A data router like the app's (`initialPath` is where it starts), so useBlocker works.
 * `staleTime` gives queries the app's freshness window (main.tsx) for tests that depend on it.
 */
export function renderApp(ui: ReactNode, initialPath = '/', staleTime = 0) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } });
  const view = render(
    <MantineProvider theme={theme}>
      <Notifications />
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={createMemoryRouter([{ path: '*', element: ui }], { initialEntries: [initialPath] })} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  return Object.assign(view, { queryClient });
}
