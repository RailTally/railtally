import { useQuery } from '@tanstack/react-query';
import { api } from './api.ts';

export interface User {
  id: string;
  displayName: string;
  email: string | null;
  isInstanceAdmin?: boolean;
}

export interface AuthStatus {
  setupRequired: boolean;
  modes: string[];
  oidc: { name: string; loginUrl: string } | null;
  user: User | null;
}

export interface CollectionSummary {
  id: string;
  name: string;
  role: 'owner' | 'editor' | 'viewer';
}

export const useAuthStatus = () =>
  useQuery({ queryKey: ['auth-status'], queryFn: () => api<AuthStatus>('/api/auth/status'), staleTime: 60_000 });

export const useCollections = (enabled: boolean) =>
  useQuery({
    queryKey: ['collections'],
    queryFn: async () => (await api<{ collections: CollectionSummary[] }>('/api/collections')).collections,
    enabled,
  });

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
