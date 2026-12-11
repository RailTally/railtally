// The third-party notices written into the web app's dist and beside the Windows app
// (pre-beta review, 2026-12-10).

import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageRoot, packagesIn, thirdPartyNotices } from '../../../scripts/third-party-notices.ts';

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

  it('supplies texts for packages that ship none, and for code built into their WebAssembly', () => {
    const text = thirdPartyNotices(
      [
        join(root, 'node_modules/react-remove-scroll-bar/dist/es2015/index.js'),
        join(root, 'node_modules/zxing-wasm/dist/reader/index.js'),
      ],
      'Test notices',
    );
    expect(text).toContain('Copyright (c) 2025 Anton Korzunov');
    expect(text).toContain('ZXing-C++');
    expect(text).toContain('Apache License');
  });

  it('fails when a bundled package has no licence text at all', () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-notices-'));
    try {
      const pkg = join(dir, 'node_modules', 'no-licence-here');
      mkdirSync(pkg, { recursive: true });
      writeFileSync(
        join(pkg, 'package.json'),
        JSON.stringify({ name: 'no-licence-here', version: '1.0.0', license: 'MIT' }),
      );
      writeFileSync(join(pkg, 'index.js'), '');
      expect(() => thirdPartyNotices([join(pkg, 'index.js')], 'x')).toThrow(/no-licence-here/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("covers LGPL code: libraries built into sharp and libheif-js, their licence files in subfolders, and the GPL's text", () => {
    const text = thirdPartyNotices(
      [join(root, 'node_modules/libheif-js/index.js')],
      'Test notices',
      // Whichever platform's sharp packages this machine has (CI runs Linux).
      readdirSync(join(root, 'node_modules/@img'))
        .filter((n) => n.startsWith('sharp-'))
        .map((n) => join(root, 'node_modules/@img', n)),
    );
    expect(text).toContain('--- libheif-wasm/LICENSE ---');
    expect(text).toMatch(/libvips\s*\|\s*LGPL/);
    expect(text).toContain('github.com/lovell/sharp-libvips');
    expect(text).toContain('GNU LESSER GENERAL PUBLIC LICENSE');
    expect(text).toContain('                    GNU GENERAL PUBLIC LICENSE');
  });
});

describe('packagesIn (the Docker images)', () => {
  it('finds every installed package, scoped and nested, and skips workspace links', () => {
    const dir = mkdtempSync(join(tmpdir(), 'railtally-modules-'));
    try {
      const pkg = (rel: string) => {
        mkdirSync(join(dir, rel), { recursive: true });
        writeFileSync(join(dir, rel, 'package.json'), '{}');
      };
      pkg('node_modules/a');
      pkg('node_modules/@s/b');
      pkg('node_modules/a/node_modules/c');
      pkg('own');
      mkdirSync(join(dir, 'node_modules/@railtally'), { recursive: true });
      symlinkSync(join(dir, 'own'), join(dir, 'node_modules/@railtally/own'), 'junction');
      mkdirSync(join(dir, 'node_modules/.bin'));
      const found = packagesIn(join(dir, 'node_modules')).map((p) =>
        p
          .slice(dir.length + 1)
          .split('\\')
          .join('/'),
      );
      expect(found).toEqual(['node_modules/@s/b', 'node_modules/a', 'node_modules/a/node_modules/c']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
