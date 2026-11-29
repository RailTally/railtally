// Metric / imperial display (roadmap 5.4). Storage units are fixed by column name (weight_g,
// length_scale_ft); the collection's `units` setting only changes what people see and type.
// Browser-safe: the web app imports this file directly (@railtally/core/units).

export type UnitSystem = 'imperial' | 'metric';

export const GRAMS_PER_OZ = 28.349523125;
export const MM_PER_IN = 25.4;
export const M_PER_FT = 0.3048;

/** How one kind of measurement is shown and typed in a unit system. */
export interface DisplayUnit {
  /** Short label for headings and field labels: "oz", "g", "scale ft", "scale m", "in", "mm". */
  label: string;
  /** Decimal places worth showing and typing. */
  decimals: number;
  /** Stored value → the number shown (rounded to `decimals`). */
  toDisplay(stored: number): number;
  /** Number typed → the stored value (rounded so re-showing it gives back what was typed). */
  fromDisplay(shown: number): number;
}

export const roundTo = (v: number, decimals: number) => {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
};

function unit(label: string, decimals: number, factor: number, storedDecimals: number): DisplayUnit {
  return {
    label,
    decimals,
    toDisplay: (stored) => roundTo(stored / factor, decimals),
    fromDisplay: (shown) => roundTo(shown * factor, storedDecimals),
  };
}

/** Model weight, stored in grams. */
export function weightUnit(system: UnitSystem): DisplayUnit {
  return system === 'metric' ? unit('g', 1, 1, 1) : unit('oz', 2, GRAMS_PER_OZ, 1);
}

/** Prototype length (scale feet or scale metres), stored in scale feet (JMRI needs feet). */
export function scaleLengthUnit(system: UnitSystem): DisplayUnit {
  return system === 'metric' ? unit('scale m', 2, 1 / M_PER_FT, 3) : unit('scale ft', 1, 1, 3);
}

/** A model's own length (the underweight report's body length), from inches. */
export function modelLengthUnit(system: UnitSystem): DisplayUnit {
  return system === 'metric' ? unit('mm', 0, 1 / MM_PER_IN, 3) : unit('in', 2, 1, 3);
}

/** A guess for a new collection: imperial for the United States (and the few others using it), else metric. */
export function guessUnitSystem(locale: string | undefined): UnitSystem {
  const region = (locale ?? '').split(/[-_]/)[1]?.toUpperCase();
  return region === 'US' || region === 'LR' || region === 'MM' ? 'imperial' : 'metric';
}
