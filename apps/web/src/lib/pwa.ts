// Installable app (roadmap 3.1, decided 2026-11-27): registers the service worker, keeps the
// browser's install prompt so the account menu can offer "Install on this device", and moves to
// a new version by itself when that can't lose anything (the maintainer, 2026-12-12): right after the page
// opens, before anyone has typed or clicked, or on the next move to another page while no form
// has unsaved changes. Otherwise it offers "New version available - Reload".

import { useSyncExternalStore } from 'react';

/** Chrome/Edge/Android's install prompt event (not in the DOM types yet). */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Swapped in tests (jsdom can't spy on location.reload). */
export const pageControl = { reload: () => window.location.reload() };

let installPrompt: InstallPromptEvent | null = null;
let waiting: ServiceWorker | null = null;
// Another tab switched to the new version: this one keeps what's on screen and offers Reload.
let replaced = false;
// This tab pressed Reload, so it reloads when the new version takes over.
let asked = false;
// How many times someone has typed, clicked or scrolled since this page opened.
let interactions = 0;
// An automatic switch in progress: the interaction count when it was asked for. If it changed
// by the time the new version takes over, the page stays and offers Reload (Codex review of
// 3be7925: activation is asynchronous and someone may start typing meanwhile).
let autoAt: number | null = null;
// Forms with unsaved changes open right now (useUnsavedChanges reports them).
let unsavedForms = 0;
const listeners = new Set<() => void>();
const notify = () => {
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Running as an installed app (home-screen icon), not in a browser tab. */
export function isInstalled(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function isIos(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

/** The browser's install prompt, when it has offered one. */
export function useInstallPrompt(): InstallPromptEvent | null {
  return useSyncExternalStore(subscribe, () => installPrompt);
}

/** A new version that is ready and waiting for "Reload". */
export function useUpdateWaiting(): boolean {
  return useSyncExternalStore(subscribe, () => waiting !== null || replaced);
}

export async function promptInstall(): Promise<boolean> {
  if (!installPrompt) return false;
  const p = installPrompt;
  await p.prompt();
  const { outcome } = await p.userChoice;
  installPrompt = null;
  notify();
  return outcome === 'accepted';
}

/** A form with unsaved changes opened (+1) or closed / was saved (-1). */
export function noteUnsavedForm(change: 1 | -1): void {
  unsavedForms = Math.max(0, unsavedForms + change);
}

/** Nothing on screen can be lost: the page is untouched and no form holds changes. */
const untouched = () => interactions === 0 && unsavedForms === 0;

/** Switches to the waiting version without a click: rechecked before the page reloads. */
function applyAutomatically(): void {
  if (asked) return; // Reload was pressed: that wins
  autoAt = interactions;
  if (!waiting) {
    autoAt = null;
    pageControl.reload(); // already taken over from another tab (checked just now)
    return;
  }
  waiting.postMessage('SKIP_WAITING');
}

/**
 * Called when the app moves to another page: a waiting version is taken now, unless a form
 * holds unsaved changes (the new page then loads from the new version).
 */
export function updateOnNavigation(): void {
  if ((waiting !== null || replaced) && unsavedForms === 0) applyAutomatically();
}

/** Switches to the waiting version; the page reloads when it takes over. */
export function applyUpdate(): void {
  if (!waiting) {
    pageControl.reload(); // already taken over from another tab
    return;
  }
  asked = true;
  waiting.postMessage('SKIP_WAITING');
}

export function startPwa(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // keep it for the menu item instead of the browser's mini-bar
    installPrompt = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    notify();
  });

  // Only built apps have a service worker (Vite's dev server has no sw.js).
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const touch = () => {
    interactions++;
  };
  for (const type of ['keydown', 'pointerdown', 'input', 'wheel'])
    window.addEventListener(type, touch, { capture: true, passive: true });
  let reloading = false;
  // The first install also takes over open tabs (clients.claim); that is not a new version.
  let hadController = navigator.serviceWorker.controller !== null;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    // Only the tab that pressed Reload reloads: another tab may hold a half-filled form
    // (Codex review #38). The others show the notice and reload when their user is ready.
    // An automatic switch reloads only if nothing happened since it was asked for.
    if (!asked && autoAt !== null && autoAt === interactions && unsavedForms === 0) {
      if (reloading) return;
      reloading = true;
      pageControl.reload();
      return;
    }
    if (!asked) {
      autoAt = null;
      waiting = null;
      replaced = true;
      notify();
      // Nothing to lose here (untouched since it opened): follow the other tab now.
      if (untouched()) applyAutomatically();
      return;
    }
    if (reloading) return;
    reloading = true;
    pageControl.reload();
  });
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      const offer = (w: ServiceWorker | null) => {
        // Only an update: the very first install has no controller and needs no reload.
        if (w && navigator.serviceWorker.controller) {
          waiting = w;
          notify();
          // Found before anyone typed or clicked (usually right after opening): take it now.
          if (untouched()) applyAutomatically();
        }
      };
      offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => {
          if (w.state === 'installed') offer(w);
        });
      });
      // Look for a new version now and then while the app stays open.
      const check = () => reg.update().catch(() => {});
      setInterval(check, 60 * 60 * 1000);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
      // Older versions' files may go if no other tab needs them. The page names its build by
      // its main script; the worker cleans only when that is its own build and this is the only
      // tab. Not from a page that stayed on the version before.
      const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
      if (entry && !replaced)
        navigator.serviceWorker.controller?.postMessage({ type: 'CLEAN_OLD', entry: new URL(entry).pathname });
    } catch {
      // No service worker (private window, blocked): the app still works online.
    }
  });
}
