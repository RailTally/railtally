// The "quiet green" look (decided 2026-11-24): neutral grey surfaces, the logo's green for
// the main action and the selected menu item, brass for highlights. Light/dark follows the
// system setting. The page backgrounds and the secondary ("dimmed") text match railtally.com,
// the community catalog and the guide (2026-12-12), so the four look like one product.

import { type CSSVariablesResolver, createTheme, type MantineColorsTuple } from '@mantine/core';

const rtgreen: MantineColorsTuple = [
  '#ecf5f0',
  '#d9eae1',
  '#b2d4c2',
  '#89bda1',
  '#6fb08f',
  '#4f9573',
  '#3d7a5d',
  '#2e5e47',
  '#234a38',
  '#17342a',
];

const brass: MantineColorsTuple = [
  '#fdf7e8',
  '#faedcc',
  '#f4db9a',
  '#eec866',
  '#e8b845',
  '#d9a531',
  '#b98a22',
  '#946d19',
  '#6e5112',
  '#4a360b',
];

// Mantine's dark greys with a faint green in them, so dark mode has the same near-black as the
// other faces: 7 is the page, 6 inputs and default buttons, 5 hover, 4 borders, 0 text.
const dark: MantineColorsTuple = [
  '#c9cfcb',
  '#b3bab5',
  '#a3ada6',
  '#6c7670',
  '#3a423d',
  '#2b322e',
  '#1f2622',
  '#121614',
  '#0e1210',
  '#0a0d0b',
];

/** Shared with site/index.html and apps/catalog/src/site.ts (`--bg`, `--muted`). */
export const pageColors = {
  light: { body: '#fafaf8', dimmed: '#5b6760' },
  dark: { body: dark[7], dimmed: dark[2] },
} as const;

/**
 * The browser bar on phones (`theme-color`): the logo green in light mode, the page in dark
 * mode. public/color-scheme.js and index.html repeat these two values (a test checks).
 */
export const themeColors = { light: rtgreen[7], dark: pageColors.dark.body } as const;

export const theme = createTheme({
  primaryColor: 'rtgreen',
  primaryShade: { light: 7, dark: 4 },
  colors: { rtgreen, brass, dark },
  // 8px corners on buttons, inputs and badges, like railtally.com, the catalog and the guide
  // (design audit FD-5, the maintainer 2026-12-12). Cards and panels already use radius="md".
  defaultRadius: 'md',
  cursorType: 'pointer',
  fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  fontFamilyMonospace: 'ui-monospace, "Cascadia Mono", Consolas, monospace',
  headings: { fontWeight: '600' },
  components: {
    Table: { defaultProps: { verticalSpacing: 6, highlightOnHover: true } },
    // Tab (or clicking away) takes the option picked with the arrow keys, like Enter does,
    // instead of clearing what was typed.
    Select: { defaultProps: { autoSelectOnBlur: true } },
  },
});

/**
 * Dark mode: dark text on the light green primary button, not white. The logo's ties and
 * tally switch to lighter greens so they don't vanish on the dark background (L3).
 *
 * Readable text (2026-12-12, at least 4.5:1 on the page and on inputs): Mantine's own dimmed
 * grey and its light-mode red (`c="red"`, field errors) are too pale, so dimmed uses the
 * other faces' muted grey and red text the darkest red in light mode. Dark mode's red text
 * (red 4) already passes; field errors there move from red 8 to red 5.
 *
 * Warning, money and highlight text (Batch B, 2026-12-12): pages write `c="orange"`,
 * `c="green"` and `c="brass"`, never a fixed shade, so each mode picks a readable one here.
 * Light mode needs darker shades than Mantine's (its orange 9 and green 9 are about 4.1:1);
 * dark mode keeps Mantine's own (shade 4, well above 4.5:1), written out so the test sees them.
 */
export const textColors = {
  light: { orange: '#b8400c', green: '#24753a', brass: brass[8] },
  dark: { orange: 'var(--mantine-color-orange-4)', green: 'var(--mantine-color-green-4)', brass: brass[4] },
} as const;

export const cssVariables: CSSVariablesResolver = () => ({
  variables: { '--rt-logo-rail': brass[5] },
  light: {
    '--mantine-color-body': pageColors.light.body,
    '--mantine-color-dimmed': pageColors.light.dimmed,
    '--mantine-color-red-text': 'var(--mantine-color-red-9)',
    '--mantine-color-error': 'var(--mantine-color-red-9)',
    '--mantine-color-orange-text': textColors.light.orange,
    '--mantine-color-green-text': textColors.light.green,
    '--mantine-color-brass-text': textColors.light.brass,
    '--rt-logo-tie': rtgreen[7],
    '--rt-logo-tally': rtgreen[9],
  },
  dark: {
    '--mantine-color-body': pageColors.dark.body,
    '--mantine-color-dimmed': pageColors.dark.dimmed,
    '--mantine-color-error': 'var(--mantine-color-red-5)',
    '--mantine-color-orange-text': textColors.dark.orange,
    '--mantine-color-green-text': textColors.dark.green,
    '--mantine-color-brass-text': textColors.dark.brass,
    '--mantine-primary-color-contrast': '#0e1a14',
    '--rt-logo-tie': rtgreen[6],
    '--rt-logo-tally': rtgreen[2],
  },
});
