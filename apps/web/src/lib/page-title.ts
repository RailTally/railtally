// Each screen gives the browser tab its own title ("Items · RailTally"), so tab lists, history
// and screen readers can tell pages apart (web design audit WD-1, 2026-12-12). RouteAnnouncer
// (components/RouteAnnouncer.tsx) reads the new title out after a page change.

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

/** `named` is false while the page has no name of its own yet (still loading). */
type Listener = (title: string, named: boolean) => void;
const listeners = new Set<Listener>();
let lastNamed = false;

/** Whether the title set last was a page's own name (not the bare "RailTally" while loading). */
export function pageTitleNamed(): boolean {
  return lastNamed;
}

/** Calls `listener` whenever a page sets a new title. Returns the unsubscribe function. */
export function onPageTitle(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Sets the tab title to "<page> · RailTally" (just "RailTally" while `page` is empty, e.g.
 * while the item's name is still loading). Call it at the top of the page component, before
 * any early return.
 */
export function usePageTitle(page?: string | null) {
  const { t } = useTranslation('shell');
  const named = Boolean(page);
  const title = page ? t('pageTitle', { page }) : t('appName');
  useEffect(() => {
    document.title = title;
    lastNamed = named;
    for (const listener of listeners) listener(title, named);
  }, [title, named]);
}
