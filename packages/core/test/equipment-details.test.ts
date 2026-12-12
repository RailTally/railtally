import { CATEGORIES } from '@railtally/shared';
import { describe, expect, it } from 'vitest';
import { DETAILS_FOR_CATEGORY, hasEquipmentDetails } from '../src/index.ts';

// One rule for "has car/engine details", used by the import, the Ops and CSV exports and mounts
// (TS-9), read from the same table the item form uses.
describe('hasEquipmentDetails', () => {
  it('follows the detail records each category may have', () => {
    for (const category of CATEGORIES) {
      expect(hasEquipmentDetails(category), category).toBe(DETAILS_FOR_CATEGORY[category].includes('equipment'));
    }
    expect(CATEGORIES.filter(hasEquipmentDetails)).toEqual(['locomotive', 'rolling_stock']);
  });
});
