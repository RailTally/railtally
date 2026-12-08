// @vitest-environment jsdom
// A new version and open tabs (Codex review #38): only the tab that pressed Reload reloads;
// another tab keeps what's on screen (a half-filled form) and offers Reload instead.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Pwa = typeof import('../src/lib/pwa.ts');

function fakeServiceWorker(controller: object | null, waiting: { postMessage: () => void } | null = null) {
  const sw = Object.assign(new EventTarget(), {
    controller,
    register: vi.fn(async () =>
      Object.assign(new EventTarget(), { waiting, installing: null, update: vi.fn(async () => {}) }),
    ),
  });
  Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
  return sw;
}

async function start(): Promise<{ pwa: Pwa; reload: ReturnType<typeof vi.fn> }> {
  vi.resetModules();
  const pwa = await import('../src/lib/pwa.ts');
  const reload = vi.fn();
  pwa.pageControl.reload = reload;
  pwa.startPwa();
  window.dispatchEvent(new Event('load'));
  await new Promise((r) => setTimeout(r, 0)); // let register() answer
  return { pwa, reload };
}

beforeEach(() => {
  vi.stubEnv('PROD', true);
  vi.useFakeTimers({ toFake: ['setInterval'] });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('updates with several tabs open', () => {
  it('another tab switching over leaves this one alone until its Reload is pressed', async () => {
    const sw = fakeServiceWorker({});
    const { pwa, reload } = await start();
    sw.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
    pwa.applyUpdate();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('the tab that pressed Reload reloads once the new version takes over', async () => {
    const waiting = { postMessage: vi.fn() };
    const sw = fakeServiceWorker({}, waiting);
    const { pwa, reload } = await start();
    pwa.applyUpdate();
    expect(waiting.postMessage).toHaveBeenCalledWith('SKIP_WAITING');
    expect(reload).not.toHaveBeenCalled();
    sw.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('the very first install taking over the page is not a new version', async () => {
    const sw = fakeServiceWorker(null);
    const { pwa, reload } = await start();
    sw.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
    // Nothing on offer: Reload would only post to a waiting worker, and there is none.
    const seen: boolean[] = [];
    const { renderHook } = await import('@testing-library/react');
    renderHook(() => seen.push(pwa.useUpdateWaiting()));
    expect(seen.at(-1)).toBe(false);
  });
});
