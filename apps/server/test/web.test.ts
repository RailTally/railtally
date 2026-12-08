import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { ownerApp, runCleanups } from './helpers.ts';

afterEach(runCleanups);

function fakeBuild(): string {
  const dir = mkdtempSync(join(tmpdir(), 'railtally-web-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');
  writeFileSync(join(dir, 'favicon.svg'), '<svg/>');
  return dir;
}

describe('serving the web app', () => {
  it('serves assets with long caching, deep links as index.html, and never shadows the API', async () => {
    const dir = fakeBuild();
    try {
      const { app } = await ownerApp({ webDir: dir });
      const asset = await app.request('/assets/app-abc123.js');
      expect(asset.status).toBe(200);
      expect(asset.headers.get('content-type')).toContain('javascript');
      expect(asset.headers.get('cache-control')).toContain('immutable');

      const deep = await app.request('/c/some-collection/items/123');
      expect(deep.status).toBe(200);
      expect(await deep.text()).toContain('id="root"');
      expect(deep.headers.get('cache-control')).toBe('no-cache');
      // No inline scripts, nothing from other sites, no framing by other sites.
      const csp = deep.headers.get('content-security-policy') ?? '';
      expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
      expect(csp).toContain("frame-ancestors 'self'");
      expect(csp).not.toContain("'unsafe-eval'");

      // The setup page's inline script runs only with that request's nonce.
      const setup = await app.request('/setup');
      const nonce = /'nonce-([^']+)'/.exec(setup.headers.get('content-security-policy') ?? '')?.[1];
      expect(nonce).toBeTruthy();
      expect(await setup.text()).toContain(`<script nonce="${nonce}">`);

      expect((await app.request('/favicon.svg')).headers.get('content-type')).toBe('image/svg+xml');
      expect((await app.request('/assets/missing.js')).status).toBe(404);
      expect((await app.request('/api/nope')).status).toBe(401);
      expect((await app.request('/healthz')).headers.get('content-type')).toContain('application/json');
      expect((await app.request('/setup')).headers.get('content-type')).toContain('text/html');
      expect(await (await app.request('/setup')).text()).not.toContain('id="root"');
      expect((await app.request('/..%2f..%2fpackage.json')).status).not.toBe(200);

      // /index.html opened directly is the app shell with its CSP, not a plain file (Codex review #26).
      const direct = await app.request('/index.html');
      expect(direct.status).toBe(200);
      expect(direct.headers.get('content-security-policy')).toBe(csp);
      const head = await app.request('/index.html', { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sends a fresh install to setup instead of the app', async () => {
    const dir = fakeBuild();
    try {
      const { freshDb } = await import('../../../packages/core/test/helpers.ts');
      const db = freshDb();
      const app = createApp({
        version: 't',
        health: () => ({ status: 'ready', migrationsApplied: 0 }),
        getDb: () => db,
        webDir: dir,
      });
      const res = await app.request('/');
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/setup');
      for (const alias of ['/index.html', '//index.html', '/%2e/index.html', '/x/%2e%2e/index.html', '/INDEX.HTML'])
        expect((await app.request(alias)).headers.get('location')).toBe('/setup');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
