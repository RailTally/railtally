// The only place the web app talks to the server. Cookies carry the session; the browser
// adds Origin, which the server's CSRF check needs on writes.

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

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    credentials: 'same-origin',
    headers: init.body === undefined ? {} : { 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = typeof data.error === 'string' ? data.error : `http_${res.status}`;
    const message = errorMessage(code, data);
    throw new ApiError(res.status, code, message, data);
  }
  return data as T;
}

const FRIENDLY = ['unauthenticated', 'forbidden', 'not_found', 'starting', 'invalid_credentials', 'too_many_attempts'];

/**
 * The error's words in the reader's language: core errors come with a message key (core.json),
 * shown translated when the language has it; otherwise the server's English, or a plain fallback.
 */
function errorMessage(code: string, data: Record<string, unknown>): string {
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
export async function apiUpload<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(path, { method: 'POST', credentials: 'same-origin', body: form });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = typeof data.error === 'string' ? data.error : `http_${res.status}`;
    const message = errorMessage(code, data);
    throw new ApiError(res.status, code, message, data);
  }
  return data as T;
}

/** `/api/collections/<id>` + path. */
export const inCollection = (collectionId: string, path: string) => `/api/collections/${collectionId}${path}`;
