// Tells screen-reader users which page they are on after moving to another one (WD-1). A single
// page app doesn't reload, so without this nothing is read out when the screen changes.
//
// After the address changes it waits for the new page to set a title of its own (a detail page
// shows just "RailTally" until its item or order has loaded, however long that takes), lets it
// settle for a moment, then reads it out once through a polite live region. A page that never
// names itself is read out after FALLBACK_MS with whatever the title is then. The very first page
// isn't announced: the screen reader already reads the page title when the app opens. The first
// page after signing in (or picking a password) is, because the app didn't reload in between.

import { VisuallyHidden } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { onPageTitle, pageTitleNamed } from '../lib/page-title.ts';

/** How long a page's title must stay the same before it is read out. */
export const ANNOUNCE_DELAY_MS = 500;
/** The longest wait for a page to name itself. */
export const FALLBACK_MS = 10_000;

let announceFirst = false;

/**
 * Called by screens shown before the app's pages (sign-in, pick a password): the first page
 * after them is a change of screen too, so it is read out.
 */
export function announceFirstPage() {
  announceFirst = true;
}

export function RouteAnnouncer() {
  const { pathname } = useLocation();
  const [message, setMessage] = useState('');
  const first = useRef(true);
  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fallback = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const announce = () => {
    clearTimeout(timer.current);
    clearTimeout(fallback.current);
    pending.current = false;
    setMessage(document.title);
  };

  // A page's own title (re)starts the short wait, so only the last one is read; a title without
  // a name (still loading) cancels it and keeps waiting.
  // biome-ignore lint/correctness/useExhaustiveDependencies: announce only touches refs and a state setter
  useEffect(
    () =>
      onPageTitle((_title, named) => {
        if (!pending.current) return;
        clearTimeout(timer.current);
        if (named) timer.current = setTimeout(announce, ANNOUNCE_DELAY_MS);
      }),
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on every address change on purpose
  useEffect(() => {
    // The stale title left by the sign-in screen mustn't be read out: wait for the page's own.
    let afterSignIn = false;
    if (first.current) {
      first.current = false;
      if (!announceFirst) return;
      announceFirst = false;
      afterSignIn = true;
    }
    pending.current = true;
    // Cleared first, so moving to a page with the same title is read out again.
    setMessage('');
    clearTimeout(timer.current);
    clearTimeout(fallback.current);
    // A page that stays mounted with the same title (All items in another collection) sets no
    // new title: start the short wait now. A new page's title, set right after this, restarts it
    // (named) or cancels it (still loading) through the listener above.
    if (!afterSignIn && pageTitleNamed()) timer.current = setTimeout(announce, ANNOUNCE_DELAY_MS);
    fallback.current = setTimeout(announce, FALLBACK_MS);
  }, [pathname]);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      clearTimeout(fallback.current);
    },
    [],
  );

  return (
    <VisuallyHidden role="status" aria-live="polite" aria-atomic="true">
      {message}
    </VisuallyHidden>
  );
}
