// Road name and number are for locomotives and rolling stock only (as on the item form).
import { describe, expect, it } from 'vitest';
import { columnsFor } from '../src/pages/ItemsPage.tsx';

const keys = (view: string, category?: Parameters<typeof columnsFor>[1]) =>
  columnsFor(view, category).map((c) => c.key);

describe('list columns', () => {
  it('keep the road column for locomotives, rolling stock and the all-items list', () => {
    expect(keys('owned')).toContain('road');
    expect(keys('owned', 'locomotive')).toContain('road');
    expect(keys('owned', 'rolling_stock')).toContain('road');
  });

  it('leave it out for categories whose form has no road fields', () => {
    for (const view of ['owned', 'wishlist', 'preordered', 'for_sale']) {
      expect(keys(view, 'vehicle')).not.toContain('road');
      expect(keys(view, 'structure')).not.toContain('road');
    }
  });
});
