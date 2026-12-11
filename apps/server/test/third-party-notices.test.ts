// The third-party notices written into the web app's dist and beside the Windows app
// (pre-beta review, 2026-12-10).

import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageRoot, thirdPartyNotices } from '../../../scripts/third-party-notices.ts';

const root = join(import.meta.dirname, '../../..');

describe('packageRoot', () => {
  it('finds the package a bundled file came from, as bundlers write paths', () => {
    expect(packageRoot('/r/node_modules/fflate/esm/index.mjs')).toBe('/r/node_modules/fflate');
    expect(packageRoot('C:\\r\\node_modules\\@mantine\\core\\esm\\x.mjs')).toBe('C:/r/node_modules/@mantine/core');
    expect(packageRoot('/r/node_modules/a/node_modules/b/i.js')).toBe('/r/node_modules/a/node_modules/b');
    expect(packageRoot('\0/r/node_modules/zxing-wasm/reader/zxing_reader.wasm?url')).toBe('/r/node_modules/zxing-wasm');
  });

  it('skips our own code', () => {
    expect(packageRoot('/r/apps/web/src/main.tsx')).toBeNull();
    expect(packageRoot('/r/node_modules/@railtally/core/src/index.ts')).toBeNull();
  });
});

describe('thirdPartyNotices', () => {
  it('lists each package once with its licence text', () => {
    const text = thirdPartyNotices(
      [
        join(root, 'node_modules/fflate/esm/index.mjs'),
        join(root, 'node_modules/fflate/lib/index.cjs'),
        join(root, 'apps/x.ts'),
      ],
      'Test notices',
    );
    expect(text.startsWith('Test notices\n')).toBe(true);
    expect(text.match(/^fflate \d/gm)).toHaveLength(1);
    expect(text).toContain('License: MIT');
    expect(text).toContain('--- LICENSE ---');
    expect(text).toContain('Permission is hereby granted');
  });
});
