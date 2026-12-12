// Small pieces around the whole app that follow the screen size and the colour scheme.

import { useComputedColorScheme } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { Notifications } from '@mantine/notifications';
import { useEffect } from 'react';
import { themeColors } from '../theme.ts';

/**
 * Toasts: bottom right on wide screens; on phones at the top, so they never cover the tab bar
 * or a sticky save bar at the bottom (WD-23). 48em is the tab bar's breakpoint (Shell).
 */
export function Toasts() {
  const wide = useMediaQuery('(min-width: 48em)', true);
  return wide ? (
    <Notifications position="bottom-right" />
  ) : (
    <Notifications
      position="top-center"
      styles={{ root: { top: 'calc(env(safe-area-inset-top) + var(--mantine-spacing-md))' } }}
    />
  );
}

/**
 * The phone's browser bar follows Light/Dark (WD-17): the logo green in light mode, the page's
 * near-black in dark mode. public/color-scheme.js sets the same colour before the app loads.
 */
export function ThemeColorSync() {
  const scheme = useComputedColorScheme('light');
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColors[scheme]);
  }, [scheme]);
  return null;
}
