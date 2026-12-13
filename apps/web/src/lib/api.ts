// The only place the web app talks to the server. Cookies carry the session; the browser
// adds Origin, which the server's CSRF check needs on writes.
//
// Every request has a time limit (Codex review 2026-12-08): without one, a connection that
// stalls without failing keeps a form busy forever, even after the server has saved. A request
// that runs out of time may still have done its work, so the message says to check first.

import { tKey } from '../i18n/index.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }

  /** Per-field messages from a `validation_failed` response. */
  get fields(): Record<string, string[]> {
    return (this.details.fields as Record<string, string[]> | undefined) ?? {};
  }
}

/** Ordinary requests: generous, since the server may be a small home machine. */
export const DEFAULT_TIMEOUT_MS = 2 * 60_000;
/** Imports, transfers and uploads: lots of rows or a big file. */
export const LONG_TIMEOUT_MS = 10 * 60_000;

/**
 * A signal that aborts after `ms`. AbortSignal.timeout where the browser has it; older ones
 * (iOS Safari 15) get the same from a timer, so requests still go out there.
 */
export function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), ms);
  return controller.signal;
}

/** Status 0, code `timeout`: no answer within the time limit (the server may still have done it). */
function timedOut(): ApiError {
  return new ApiError(0, 'timeout', tKey('errors:timeout'), {});
}

/**
 * fetch with a time limit (`null` = none: backups and restores can take a long time), and the
 * reply read as JSON within the same limit. Whether the limit ran out is read from the signal,
 * not the error's name, since browsers differ in what they throw while the body is read.
 */
async function fetchJson(
  path: string,
  init: RequestInit,
  timeoutMs: number | null,
): Promise<{ res: Response; data: Record<string, unknown> }> {
  const signal = timeoutMs === null ? undefined : timeoutSignal(timeoutMs);
  let res: Response;
  try {
    res = await fetch(path, signal ? { ...init, signal } : init);
  } catch (err) {
    if (signal?.aborted) throw timedOut();
    throw err;
  }
  if (res.status === 204) return { res, data: {} };
  try {
    return { res, data: (await res.json()) as Record<string, unknown> };
  } catch {
    if (signal?.aborted) throw timedOut();
    return { res, data: {} }; // not JSON: an error reply's status still says what happened
  }
}

export async function api<T>(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    timeoutMs?: number | null;
    /**
     * Sent as Idempotency-Key: the same id on a retry (the reply was lost) gets the first answer
     * instead of a second record (W12). Keep one per form until it saves.
     */
    requestId?: string;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = init.body === undefined ? {} : { 'content-type': 'application/json' };
  if (init.requestId) headers['idempotency-key'] = init.requestId;
  const { res, data } = await fetchJson(
    path,
    {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    },
    init.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : init.timeoutMs,
  );
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const code = typeof data.error === 'string' ? data.error : `http_${res.status}`;
    const message = errorMessage(code, data);
    throw new ApiError(res.status, code, message, data);
  }
  return data as T;
}

/** The server's largest page for item and order lists. */
export const PAGE_SIZE = 1000;

/**
 * Every row of an item or order list, a page at a time (Codex review #37: one request stopped
 * at 1000). Stops when the server says no page follows (`more: false`, item lists: bulk edit's
 * pages can be short or empty before the end), else at a short page. A row added between
 * requests can shift into the next page: duplicates are dropped by id.
 */
export async function apiAllPages<T extends { id: string }>(path: string, params: URLSearchParams): Promise<T[]> {
  const rows = new Map<string, T>();
  for (let offset = 0; offset < 200 * PAGE_SIZE; offset += PAGE_SIZE) {
    const q = new URLSearchParams(params);
    q.set('limit', String(PAGE_SIZE));
    q.set('offset', String(offset));
    const { items: page, more } = await api<{ items: T[]; more?: boolean }>(`${path}?${q}`);
    for (const r of page) if (!rows.has(r.id)) rows.set(r.id, r);
    if (more === false || (more === undefined && page.length < PAGE_SIZE)) break;
  }
  return [...rows.values()];
}

/** A core message as the server sends it inside data (not as an error body): key, values, English. */
export interface CoreMessage {
  key: string;
  params?: Record<string, unknown>;
  text: string;
}

/** A core message in the reader's language (core.json), or its English when the key is unknown. */
export function coreMessageText(m: CoreMessage): string {
  return tKey(`core:${m.key}`, { ...(m.params ?? {}), defaultValue: m.text });
}

const FRIENDLY = ['unauthenticated', 'forbidden', 'not_found', 'starting', 'invalid_credentials', 'too_many_attempts'];

/**
 * The error's words in the reader's language: core errors come with a message key (core.json),
 * shown translated when the language has it; otherwise the server's English, or a plain fallback.
 */
export function errorMessage(code: string, data: Record<string, unknown>): string {
  const english = typeof data.message === 'string' ? data.message : friendly(code);
  if (typeof data.messageKey !== 'string') return english;
  const params = typeof data.params === 'object' && data.params ? (data.params as Record<string, unknown>) : {};
  return tKey(`core:${data.messageKey}`, { ...params, defaultValue: english });
}

/** A plain-words message for an error the server sent without one (src/locales/<language>/errors.json). */
function friendly(code: string): string {
  const key = code === 'insufficient_scope' ? 'forbidden' : code;
  return tKey(FRIENDLY.includes(key) ? `errors:${key}` : 'errors:unknown');
}

/** Multipart upload (files). Same error handling as api(). */
export async function apiUpload<T>(
  path: string,
  form: FormData,
  timeoutMs: number | null = LONG_TIMEOUT_MS,
): Promise<T> {
  const { res, data } = await fetchJson(path, { method: 'POST', credentials: 'same-origin', body: form }, timeoutMs);
  if (!res.ok) {
    const code = typeof data.error === 'string' ? data.error : `http_${res.status}`;
    const message = errorMessage(code, data);
    throw new ApiError(res.status, code, message, data);
  }
  return data as T;
}

/** `/api/collections/<id>` + path. */
export const inCollection = (collectionId: string, path: string) => `/api/collections/${collectionId}${path}`;
