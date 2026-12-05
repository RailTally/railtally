// The "quiet green" look (decided 2026-11-24): neutral grey surfaces, the logo's green for
// the main action and the selected menu item, brass for highlights. Light/dark follows the
// system setting.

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

export const theme = createTheme({
  primaryColor: 'rtgreen',
  primaryShade: { light: 7, dark: 4 },
  colors: { rtgreen, brass },
  defaultRadius: 'sm',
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
 */
export const cssVariables: CSSVariablesResolver = () => ({
  variables: { '--rt-logo-rail': brass[5] },
  light: { '--rt-logo-tie': rtgreen[7], '--rt-logo-tally': rtgreen[9] },
  dark: {
    '--mantine-primary-color-contrast': '#0e1a14',
    '--rt-logo-tie': rtgreen[6],
    '--rt-logo-tally': rtgreen[2],
  },
});
