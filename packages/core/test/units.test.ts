import { describe, expect, it } from 'vitest';
import { guessUnitSystem, modelLengthUnit, scaleLengthUnit, weightUnit } from '../src/units.ts';

describe('metric / imperial display', () => {
  it('shows stored grams as ounces or grams, and stores what was typed back', () => {
    const oz = weightUnit('imperial');
    const g = weightUnit('metric');
    expect([oz.label, g.label]).toEqual(['oz', 'g']);
    expect(oz.toDisplay(127.6)).toBe(4.5);
    expect(oz.fromDisplay(4.5)).toBe(127.6);
    expect(g.toDisplay(127.6)).toBe(127.6);
    // Whatever someone types comes back the same after saving.
    for (const typed of [0.25, 1, 1.23, 3.75, 12.5]) expect(oz.toDisplay(oz.fromDisplay(typed))).toBe(typed);
  });

  it('shows prototype length in scale feet or scale metres, stored in feet', () => {
    const ft = scaleLengthUnit('imperial');
    const m = scaleLengthUnit('metric');
    expect(ft.toDisplay(50)).toBe(50);
    expect(m.label).toBe('scale m');
    expect(m.toDisplay(50)).toBe(15.24);
    expect(m.fromDisplay(15.24)).toBe(50);
    for (const typed of [12.5, 15.24, 20, 26.4]) expect(m.toDisplay(m.fromDisplay(typed))).toBe(typed);
  });

  it('shows a model length in inches or millimetres', () => {
    expect(modelLengthUnit('imperial').toDisplay(4.5)).toBe(4.5);
    expect(modelLengthUnit('metric').toDisplay(4.5)).toBe(114);
  });

  it('guesses imperial only for the United States', () => {
    expect(guessUnitSystem('en-US')).toBe('imperial');
    expect(guessUnitSystem('en-GB')).toBe('metric');
    expect(guessUnitSystem('de-DE')).toBe('metric');
    expect(guessUnitSystem('en')).toBe('metric');
    expect(guessUnitSystem(undefined)).toBe('metric');
  });
});
