// @vitest-environment jsdom
// How the Track page words a count: packs for sealed and opened packs, pieces otherwise, and a
// variety pack (counted in whole packs) always in packs (counted-track redesign T9).

import { describe, expect, it } from 'vitest';
import { piecesText } from '../src/pages/TrackPage.tsx';
import { renderApp } from './render.tsx';

describe('track counts', () => {
  it('words packs, pieces and variety packs', () => {
    renderApp(<div />); // sets up translations
    expect(piecesText(8, 4, true)).toBe('2 packs');
    expect(piecesText(9, 4, true)).toMatch(/^2 packs/);
    expect(piecesText(8, 4, false)).toBe('8 pcs');
    expect(piecesText(1, 1, true)).toBe('1 pc');
    expect(piecesText(1, 1, true, true)).toBe('1 pack');
    expect(piecesText(3, 1, false, true)).toBe('3 packs');
    expect(piecesText(0, 1, true, true)).toBe('—');
    // An older variety pack that kept a pack size of 2: four units are two packs.
    expect(piecesText(4, 2, true, true)).toBe('2 packs');
    expect(piecesText(4, 2, false, true)).toBe('2 packs');
  });
});
