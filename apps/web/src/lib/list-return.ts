// Where an item page's back link goes: the item list the person opened it from, with its
// tab, filters, search, page and sort. Kept in sessionStorage (per browser tab) rather than
// in router state, so it survives the item → edit → item round trip.
import { STATUS_VIEWS } from './labels.ts';
import type { Status } from './queries.ts';

const KEY = 'railtally.itemsReturn';

export interface ListReturn {
  /** The list's path, e.g. `/c/<id>/locomotives` or `/c/<id>/items`. */
  path: string;
  /** Its query string, including the leading `?` (or empty). */
  search: string;
  page: number;
  sort: { key: string; desc: boolean } | null;
}

/** Router state the back link sends, so the list restores its page and sort. */
export const RESTORE_STATE = { restoreList: true } as const;

export function rememberList(entry: ListReturn): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(entry));
  } catch {
    // Storage blocked (private mode): the back link falls back to the item's own tab.
  }
}

export function recalledList(): ListReturn | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<ListReturn>;
    if (typeof v.path !== 'string' || typeof v.search !== 'string') return null;
    return {
      path: v.path,
      search: v.search,
      page: typeof v.page === 'number' && v.page >= 1 ? v.page : 1,
      sort: v.sort && typeof v.sort.key === 'string' ? { key: v.sort.key, desc: Boolean(v.sort.desc) } : null,
    };
  } catch {
    return null;
  }
}

/** The page and sort to start a list with: the remembered ones when the back link brought us here. */
export function restoredListState(path: string, search: string, state: unknown): Pick<ListReturn, 'page' | 'sort'> {
  const back = (state as { restoreList?: boolean } | null)?.restoreList;
  const saved = back ? recalledList() : null;
  if (saved && saved.path === path && saved.search === search) return { page: saved.page, sort: saved.sort };
  return { page: 1, sort: null };
}

/** The status tab an item lives in, as a query string for the list (`''` for Owned, the default tab). */
export function viewSearchFor(status: Status): string {
  const view = STATUS_VIEWS.find((v) => v.statuses.includes(status))?.value;
  return view && view !== 'owned' ? `?view=${view}` : '';
}
