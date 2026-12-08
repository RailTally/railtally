import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, apiUpload } from '../src/lib/api.ts';

// A server that never answers: the request only ends when its signal aborts it.
function stalledFetch() {
  return vi.fn(
    (_path: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('request time limit (Codex review 2026-12-08)', () => {
  it('gives up on a request that gets no answer, with a timeout error', async () => {
    vi.stubGlobal('fetch', stalledFetch());
    const err = await api('/api/x', { timeoutMs: 20 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('timeout');
    expect((err as ApiError).status).toBe(0);
  });

  it('times out a reply that stalls after its first part, instead of calling it a success', async () => {
    // 200 headers arrive, then the body never finishes; the browser may say AbortError here.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_path: string, init?: RequestInit) => ({
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          }),
      })),
    );
    const err = await api('/api/x', { method: 'POST', body: {}, timeoutMs: 20 }).catch((e: unknown) => e);
    expect((err as ApiError).code).toBe('timeout');
  });

  it('works in browsers without AbortSignal.timeout (iOS Safari 15)', async () => {
    vi.stubGlobal(
      'AbortSignal',
      Object.assign(() => {}, { timeout: undefined }),
    );
    vi.stubGlobal('fetch', stalledFetch());
    const err = await api('/api/x', { timeoutMs: 20 }).catch((e: unknown) => e);
    expect((err as ApiError).code).toBe('timeout');
  });

  it('times out uploads too', async () => {
    vi.stubGlobal('fetch', stalledFetch());
    const err = await apiUpload('/api/x', new FormData(), 20).catch((e: unknown) => e);
    expect((err as ApiError).code).toBe('timeout');
  });

  it('sends no time limit when told not to (backups, restores)', async () => {
    const fetch = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await api('/api/x', { timeoutMs: null });
    expect((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].signal).toBeUndefined();
  });

  it('passes other network errors through unchanged', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    await expect(api('/api/x')).rejects.toBeInstanceOf(TypeError);
  });
});
