// @vitest-environment jsdom
// The setup page's script, run against stand-in answers (Antigravity review R4-R6).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SETUP_PAGE } from '../src/setup-page.ts';

const body = SETUP_PAGE.split(/<body[^>]*>/)[1]?.split('<script>')[0] ?? '';
const script = SETUP_PAGE.split('<script>')[1]?.split('</script>')[0] ?? '';

afterEach(() => vi.unstubAllGlobals());

// The server's TypeScript has no DOM types (a DOM lib would clash with Node's): just what's used.
interface El {
  hidden: boolean;
  value: string;
  dispatchEvent(event: unknown): boolean;
}
const page = globalThis as unknown as {
  document: { body: { innerHTML: string }; getElementById(id: string): El; querySelector(selector: string): El };
  Event: new (type: string) => unknown;
};

async function run(answers: Record<string, { ok: boolean; body: unknown }>) {
  page.document.body.innerHTML = body;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const a = answers[url] ?? { ok: false, body: {} };
      return { ok: a.ok, json: async () => a.body };
    }),
  );
  // biome-ignore lint/security/noGlobalEval: runs the page's own script, as the browser would.
  (0, eval)(script);
  // Let its awaits settle.
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
}

const $ = (id: string) => page.document.getElementById(id);

const setupStatus = (extra: Record<string, unknown> = {}) => ({
  setupRequired: true,
  modes: ['local'],
  oidc: [],
  setup: { always: true },
  ...extra,
});

describe('setup page script', () => {
  it('doesn’t say setup is complete when the server couldn’t start (R4)', async () => {
    await run({ '/api/auth/status': { ok: false, body: {} }, '/healthz': { ok: false, body: { status: 'failed' } } });
    expect($('done').hidden).toBe(false);
    expect($('done-title').hidden).toBe(true);
  });

  it('drops "(optional)" on the username once a password is typed (R5)', async () => {
    await run({ '/api/auth/status': { ok: true, body: setupStatus() } });
    expect($('username-hint').hidden).toBe(false);
    const password = page.document.querySelector('input[name="password"]');
    password.value = 'secret secret';
    password.dispatchEvent(new page.Event('input'));
    expect($('username-hint').hidden).toBe(true);
  });

  it('hides the online lookup choices on a demo install (R6)', async () => {
    await run({ '/api/auth/status': { ok: true, body: setupStatus({ demo: { enabled: true, sandbox: null } }) } });
    expect($('online').hidden).toBe(true);
  });

  it('shows the online lookup choices on a normal install', async () => {
    await run({ '/api/auth/status': { ok: true, body: setupStatus() } });
    expect($('online').hidden).toBe(false);
  });
});
