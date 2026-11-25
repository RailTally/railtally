// Icons Tabler doesn't have, drawn on its 24×24 grid with its stroke style (round caps and
// joins, stroke = currentColor), so they sit next to Tabler icons without looking different.

import { createReactComponent } from '@tabler/icons-react';

/** A boxcar on a rail: body, sliding door with its frame, two wheels. For "Rolling stock". */
export const IconBoxcar = createReactComponent('outline', 'boxcar', 'Boxcar', [
  ['path', { d: 'M4 6h16a1 1 0 0 1 1 1v7a1 1 0 0 1 -1 1h-16a1 1 0 0 1 -1 -1v-7a1 1 0 0 1 1 -1z', key: 'body' }],
  ['path', { d: 'M9.5 6v9', key: 'door-left' }],
  ['path', { d: 'M14.5 6v9', key: 'door-right' }],
  ['path', { d: 'M9.5 15l5 -9', key: 'door-brace' }],
  ['circle', { cx: '7', cy: '17', r: '1.5', key: 'wheel-a' }],
  ['circle', { cx: '17', cy: '17', r: '1.5', key: 'wheel-b' }],
  ['path', { d: 'M3 20h18', key: 'rail' }],
]);
