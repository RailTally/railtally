// The NMRA decoder maker list (pre-beta review 7f): names as the NMRA prints them, with nothing
// left over from the PDF's page headers.

import { describe, expect, it } from 'vitest';
import { NMRA_MANUFACTURERS } from '../src/nmra-manufacturers.ts';

describe('NMRA manufacturer IDs', () => {
  it('has clean names', () => {
    for (const [id, m] of NMRA_MANUFACTURERS) {
      expect(m.name, `ID ${id}`).not.toMatch(/S-9\.2\.2|Page \d+ of \d+|Revised:/);
      expect(m.name, `ID ${id}`).toBe(m.name.trim());
    }
    expect(NMRA_MANUFACTURERS.get(71)?.name).toBe('New York Byano Limited');
    expect(NMRA_MANUFACTURERS.get(109)?.name).toBe('Viessmann Modellspielwaren GmbH');
    expect(NMRA_MANUFACTURERS.get(128)?.name).toBe('Frateschi Model Trains');
  });
});
