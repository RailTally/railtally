// Installable app (roadmap 3.1, decided 2026-11-27): registers the service worker, offers a
// "New version available - Reload" notice instead of updating under someone, and keeps the
// browser's install prompt so the account menu can offer "Install on this device".

import { useSyncExternalStore } from 'react';

/** Chrome/Edge/Android's install prompt event (not in the DOM types yet). */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let installPrompt: InstallPromptEvent | null = null;
let waiting: ServiceWorker | null = null;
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
  return useSyncExternalStore(subscribe, () => waiting !== null);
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

/** Switches to the waiting version; the page reloads when it takes over. */
export function applyUpdate(): void {
  waiting?.postMessage('SKIP_WAITING');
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
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      const offer = (w: ServiceWorker | null) => {
        // Only an update: the very first install has no controller and needs no reload.
        if (w && navigator.serviceWorker.controller) {
          waiting = w;
          notify();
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
    } catch {
      // No service worker (private window, blocked): the app still works online.
    }
  });
}
