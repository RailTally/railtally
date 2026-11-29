// The collection's metric / imperial choice (Settings → General → Units), with the converters
// for each kind of measurement. Storage never changes; only what people see and type.

import { modelLengthUnit, scaleLengthUnit, type UnitSystem, weightUnit } from '@railtally/core/units';
import { useSettings } from './queries.ts';

export function unitsFor(system: UnitSystem) {
  return {
    system,
    weight: weightUnit(system),
    scaleLength: scaleLengthUnit(system),
    modelLength: modelLengthUnit(system),
  };
}

export type Units = ReturnType<typeof unitsFor>;

export function useUnits(collectionId: string): Units {
  const settings = useSettings(collectionId);
  return unitsFor(settings.data?.collection.units === 'metric' ? 'metric' : 'imperial');
}

/** "12.5 oz" / "354.4 g" for a read-only page; null when unknown. */
export function showMeasure(stored: number | null | undefined, u: Units['weight']): string | null {
  return stored == null
    ? null
    : `${u.toDisplay(stored).toLocaleString(undefined, { maximumFractionDigits: u.decimals })} ${u.label}`;
}
