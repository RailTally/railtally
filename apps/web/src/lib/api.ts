// The only place the web app talks to the server. Cookies carry the session; the browser
// adds Origin, which the server's CSRF check needs on writes.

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
    const message = typeof data.message === 'string' ? data.message : friendly(code);
    throw new ApiError(res.status, code, message, data);
  }
  return data as T;
}

function friendly(code: string): string {
  switch (code) {
    case 'unauthenticated':
      return 'Your session ended. Sign in again.';
    case 'forbidden':
    case 'insufficient_scope':
      return "You don't have permission to do that.";
    case 'not_found':
      return "That doesn't exist (or was deleted).";
    case 'starting':
      return 'RailTally is still starting. Try again in a moment.';
    case 'invalid_credentials':
      return 'Wrong username or password.';
    case 'too_many_attempts':
      return 'Too many attempts. Wait 15 minutes and try again.';
    default:
      return 'Something went wrong. Try again.';
  }
}

/** Multipart upload (files). Same error handling as api(). */
export async function apiUpload<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(path, { method: 'POST', credentials: 'same-origin', body: form });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = typeof data.error === 'string' ? data.error : `http_${res.status}`;
    const message = typeof data.message === 'string' ? data.message : friendly(code);
    throw new ApiError(res.status, code, message, data);
  }
  return data as T;
}

/** `/api/collections/<id>` + path. */
export const inCollection = (collectionId: string, path: string) => `/api/collections/${collectionId}${path}`;
