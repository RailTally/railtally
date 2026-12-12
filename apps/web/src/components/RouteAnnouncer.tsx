// Tells screen-reader users which page they are on after moving to another one (WD-1). A single
// page app doesn't reload, so without this nothing is read out when the screen changes.
//
// After the address changes it waits a moment for the new page to set its title (a detail page
// may first show "Order · RailTally" and then the order's own name once it has loaded), then reads
// the title out once through a polite live region. The very first page isn't announced: the
// screen reader already reads the page title when the app opens.

import { VisuallyHidden } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { onPageTitle } from '../lib/page-title.ts';

/** How long to wait for the page's final title before reading it out. */
export const ANNOUNCE_DELAY_MS = 500;

export function RouteAnnouncer() {
  const { pathname } = useLocation();
  const [message, setMessage] = useState('');
  const first = useRef(true);
  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const schedule = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      pending.current = false;
      setMessage(document.title);
    }, ANNOUNCE_DELAY_MS);
  };

  // A title set while a page change is pending restarts the wait, so only the last one is read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: schedule only touches refs and state setters
  useEffect(
    () =>
      onPageTitle(() => {
        if (pending.current) schedule();
      }),
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on every address change on purpose
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    pending.current = true;
    // Cleared first, so moving to a page with the same title is read out again.
    setMessage('');
    schedule();
  }, [pathname]);

  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <VisuallyHidden role="status" aria-live="polite" aria-atomic="true">
      {message}
    </VisuallyHidden>
  );
}
