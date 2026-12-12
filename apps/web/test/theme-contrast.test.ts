// Readable text in light and dark mode (2026-12-12, Batch E): the secondary "dimmed" grey and
// the red used for errors must reach 4.5:1 on the page and on inputs. Mantine's own values
// were around 3.3:1 in light mode.

import { DEFAULT_THEME, mergeMantineTheme } from '@mantine/core';
import { describe, expect, it } from 'vitest';
import { cssVariables, pageColors, theme } from '../src/theme.ts';

const full = mergeMantineTheme(DEFAULT_THEME, theme);
const vars = cssVariables(full);

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** A colour from the resolver: a plain hex, or `var(--mantine-color-<name>-<shade>)`. */
function resolve(value: string | undefined): string {
  const m = value?.match(/^var\(--mantine-color-([a-z]+)-(\d)\)$/);
  if (m) return full.colors[m[1] as string]?.[Number(m[2])] as string;
  if (!value?.startsWith('#')) throw new Error(`can't resolve ${value}`);
  return value;
}

describe('theme contrast', () => {
  const dark = full.colors.dark;
  const light = {
    surfaces: [pageColors.light.body, '#ffffff', full.colors.gray[0]],
    dimmed: resolve(vars.light['--mantine-color-dimmed']),
    redText: resolve(vars.light['--mantine-color-red-text']),
    error: resolve(vars.light['--mantine-color-error']),
  };
  const darkMode = {
    // Page, inputs and default buttons, hover.
    surfaces: [pageColors.dark.body, dark[6], dark[5]],
    dimmed: resolve(vars.dark['--mantine-color-dimmed']),
    // Mantine's dark red text is red 4; we leave it as it is.
    redText: full.colors.red[4],
    error: resolve(vars.dark['--mantine-color-error']),
    text: dark[0],
  };

  it('uses the same page backgrounds as the other faces', () => {
    expect(vars.light['--mantine-color-body']).toBe('#fafaf8');
    expect(vars.dark['--mantine-color-body']).toBe('#121614');
  });

  it.each(light.surfaces)('light text is readable on %s', (bg) => {
    for (const fg of [light.dimmed, light.redText, light.error]) expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(darkMode.surfaces)('dark text is readable on %s', (bg) => {
    for (const fg of [darkMode.dimmed, darkMode.redText, darkMode.error, darkMode.text])
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
});
