// @vitest-environment jsdom
// Phones: Mantine draws a toast container for every position, not only the one asked for. A top
// offset given through `styles` reached the bottom containers too, stretching them over the whole
// screen, so no tap reached the page on iPhones (0.9.0). The offset now goes through a class
// that only the top containers match.

import { MantineProvider } from '@mantine/core';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Toasts } from '../src/components/AppChrome.tsx';
import { theme } from '../src/theme.ts';
import './render.tsx';

describe('Toasts on a phone', () => {
  it('gives no toast container an inline top, so a bottom one cannot stretch over the page', () => {
    render(
      <MantineProvider theme={theme}>
        <Toasts />
      </MantineProvider>,
    );
    const roots = [...document.querySelectorAll<HTMLElement>('.mantine-Notifications-root')];
    expect(roots.length).toBeGreaterThan(0);
    expect(roots.some((r) => r.dataset.position === 'top-center')).toBe(true);
    for (const root of roots) expect(root.style.top).toBe('');
  });
});
