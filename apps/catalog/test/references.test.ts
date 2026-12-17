import { describe, expect, it } from 'vitest';
import { BUNDLED_SEED_DIR } from '../src/config.ts';
import { loadReferences } from '../src/references.ts';

const refs = loadReferences(BUNDLED_SEED_DIR);

describe('retired seed keys (car sub-types split into length and style, 2026-12-17)', () => {
  it('reads a retired key as its replacement, for stored products and older installs', () => {
    expect(refs.get('car_type', 'car_type:boxcar-40')?.key).toBe('car_type:boxcar');
    expect(refs.resolve('car_type', 'car_type:flatcar-89')?.key).toBe('car_type:flatcar');
    expect(refs.get('car_type', 'car_type:gondola-65-mill')?.name).toBe('Mill gondola');
  });

  it('lists each entry once and finds the old names as other names', () => {
    const boxcars = refs.list('car_type').filter((e) => e.key === 'car_type:boxcar');
    expect(boxcars).toHaveLength(1);
    expect(refs.resolve('car_type', "50' boxcar")?.key).toBe('car_type:boxcar');
    expect(refs.resolve('car_type', "86' high-cube boxcar")?.name).toBe('High-cube boxcar');
  });
});
