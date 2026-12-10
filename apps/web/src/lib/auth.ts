import { useQuery } from '@tanstack/react-query';
import { ApiError, api } from './api.ts';

export interface User {
  id: string;
  displayName: string;
  email: string | null;
  isInstanceAdmin?: boolean;
  /** An administrator set their password: they pick their own before anything else. */
  mustChangePassword?: boolean;
}

export interface AuthStatus {
  setupRequired: boolean;
  modes: string[];
  /** Single sign-on providers, one login button each. */
  oidc: { id: string; name: string; loginUrl: string }[];
  user: User | null;
  /** Opened without signing in (Settings → Sign-in): "Sign out" becomes "Sign in as someone else". */
  openedAs?: boolean;
  /** Running in the desktop app's own window: it's already an installed app. */
  desktopApp?: boolean;
  /** A single sign-on sign-in with no account, which they can link by signing in with their password. */
  pendingLink?: { providerName: string; displayName: string | null; email: string | null } | null;
  /** Demo install (railtally.app): `sandbox` is set when the signed-in person is a demo visitor. */
  demo?: { enabled: boolean; sandbox: { expiresAt: number; idleMinutes: number } | null } | null;
}

export interface CollectionSummary {
  id: string;
  name: string;
  role: 'owner' | 'editor' | 'viewer';
}

/**
 * The installed app must open at a show with no signal (roadmap 3.2): the last answers to
 * "who am I" and "which collections" are kept on this device and used only when the server
 * can't be reached at all (a network error, not a "signed out" answer).
 */
async function withOfflineFallback<T>(key: string, load: () => Promise<T>): Promise<T> {
  try {
    const fresh = await load();
    try {
      localStorage.setItem(key, JSON.stringify(fresh));
    } catch {}
    return fresh;
  } catch (err) {
    // A real answer from the server (401 etc.) is thrown on; no connection, or no answer in
    // time (a dead link at a show), falls back to the saved copy.
    const unreachable = err instanceof TypeError || (err instanceof ApiError && err.code === 'timeout');
    if (!unreachable) throw err;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(key);
    } catch {}
    if (saved === null) throw err;
    return JSON.parse(saved) as T;
  }
}

const offlineFriendly = {
  networkMode: 'always' as const,
  retry: (count: number) => navigator.onLine && count < 2,
};

export const useAuthStatus = () =>
  useQuery({
    queryKey: ['auth-status'],
    queryFn: () => withOfflineFallback('railtally.offline.authStatus', () => api<AuthStatus>('/api/auth/status')),
    staleTime: 60_000,
    ...offlineFriendly,
  });

export const useCollections = (enabled: boolean) =>
  useQuery({
    queryKey: ['collections'],
    queryFn: () =>
      withOfflineFallback(
        'railtally.offline.collections',
        async () => (await api<{ collections: CollectionSummary[] }>('/api/collections')).collections,
      ),
    enabled,
    ...offlineFriendly,
  });

/** Forgets the saved sign-in (on sign out), so a shared device doesn't open as you offline. */
export function forgetOfflineSignIn(): void {
  try {
    localStorage.removeItem('railtally.offline.authStatus');
    localStorage.removeItem('railtally.offline.collections');
  } catch {}
}

const LAST = 'railtally.lastCollection';

/** Remembered per browser; a convenience only, so failures are ignored. */
export function rememberCollection(id: string): void {
  try {
    localStorage.setItem(LAST, id);
  } catch {}
}

export function lastCollection(): string | null {
  try {
    return localStorage.getItem(LAST);
  } catch {
    return null;
  }
}
