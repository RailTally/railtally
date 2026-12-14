// @vitest-environment jsdom
// A new version and open tabs (Codex review #38): a tab someone is using keeps what's on screen
// (a half-filled form) and offers Reload; an untouched tab, or a move to another page with no
// unsaved form, takes the new version by itself (the maintainer, 2026-12-12).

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

async function start(opts: { touched?: boolean } = {}): Promise<{ pwa: Pwa; reload: ReturnType<typeof vi.fn> }> {
  vi.resetModules();
  const pwa = await import('../src/lib/pwa.ts');
  const reload = vi.fn();
  pwa.pageControl.reload = reload;
  pwa.startPwa();
  if (opts.touched) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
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
    const sw = fakeServiceWorker({ postMessage: vi.fn() });
    const { pwa, reload } = await start({ touched: true });
    sw.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
    pwa.applyUpdate();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('the tab that pressed Reload reloads once the new version takes over', async () => {
    const waiting = { postMessage: vi.fn() };
    const sw = fakeServiceWorker({ postMessage: vi.fn() }, waiting);
    const { pwa, reload } = await start({ touched: true });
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

describe('taking a new version by itself', () => {
  it('takes it right away when the page was just opened and nothing was typed or clicked', async () => {
    const waiting = { postMessage: vi.fn() };
    const sw = fakeServiceWorker({ postMessage: vi.fn() }, waiting);
    const { reload } = await start();
    expect(waiting.postMessage).toHaveBeenCalledWith('SKIP_WAITING');
    sw.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits once someone has typed, and takes it on the next move to another page', async () => {
    const waiting = { postMessage: vi.fn() };
    fakeServiceWorker({ postMessage: vi.fn() }, waiting);
    const { pwa } = await start({ touched: true });
    expect(waiting.postMessage).not.toHaveBeenCalled();
    pwa.updateOnNavigation();
    expect(waiting.postMessage).toHaveBeenCalledWith('SKIP_WAITING');
  });

  it('never while a form has unsaved changes', async () => {
    const waiting = { postMessage: vi.fn() };
    fakeServiceWorker({ postMessage: vi.fn() }, waiting);
    vi.resetModules();
    const pwa = await import('../src/lib/pwa.ts');
    pwa.pageControl.reload = vi.fn();
    pwa.noteUnsavedForm(1); // a form is dirty before the update is found
    pwa.startPwa();
    window.dispatchEvent(new Event('load'));
    await new Promise((r) => setTimeout(r, 0));
    expect(waiting.postMessage).not.toHaveBeenCalled();
    pwa.updateOnNavigation();
    expect(waiting.postMessage).not.toHaveBeenCalled();
    pwa.noteUnsavedForm(-1); // saved
    pwa.updateOnNavigation();
    expect(waiting.postMessage).toHaveBeenCalledWith('SKIP_WAITING');
  });

  it('an untouched tab follows another tab that switched over', async () => {
    const sw = fakeServiceWorker({ postMessage: vi.fn() });
    const { reload } = await start();
    sw.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('stays put if someone starts typing while the new version is taking over', async () => {
    const waiting = { postMessage: vi.fn() };
    const sw = fakeServiceWorker({ postMessage: vi.fn() }, waiting);
    const { pwa, reload } = await start();
    expect(waiting.postMessage).toHaveBeenCalledWith('SKIP_WAITING'); // asked automatically
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })); // typing meanwhile
    sw.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
    const { renderHook } = await import('@testing-library/react');
    const seen: boolean[] = [];
    renderHook(() => seen.push(pwa.useUpdateWaiting()));
    expect(seen.at(-1)).toBe(true); // the Reload notice instead
  });

  it('stays put if a form got unsaved changes while the new version was taking over', async () => {
    const waiting = { postMessage: vi.fn() };
    const sw = fakeServiceWorker({ postMessage: vi.fn() }, waiting);
    const { pwa, reload } = await start();
    pwa.noteUnsavedForm(1);
    sw.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
    pwa.noteUnsavedForm(-1);
  });
});
