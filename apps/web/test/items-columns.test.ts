// Road name and number are for locomotives and rolling stock only (as on the item form).
import { describe, expect, it } from 'vitest';
import { columnsFor, firstColumnText, spliceVisible } from '../src/pages/ItemsPage.tsx';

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

describe('spliceVisible', () => {
  const full = ['name', 'road', 'maker', 'scale'];
  it('keeps a hidden column where it was while the shown ones move', () => {
    expect(spliceVisible(full, ['scale', 'name', 'maker'])).toEqual(['scale', 'road', 'name', 'maker']);
    expect(spliceVisible(full, ['name', 'maker', 'scale'])).toEqual(full);
  });
  it('leaves the order alone when nothing is hidden', () => {
    expect(spliceVisible(full, ['road', 'name', 'scale', 'maker'])).toEqual(['road', 'name', 'scale', 'maker']);
  });
});

describe('first column text', () => {
  const loco = {
    category: 'locomotive',
    carType: null,
    prototypeModel: 'EMD GP38-2',
    displayName: 'Union Pacific 2001',
  };
  it('shows a locomotive prototype model, falling back to its name', () => {
    expect(firstColumnText(loco as never)).toBe('EMD GP38-2');
    expect(firstColumnText({ ...loco, prototypeModel: null } as never)).toBe('Union Pacific 2001');
    expect(firstColumnText({ ...loco, prototypeModel: null, displayName: null } as never)).toBeNull();
  });
  it('keeps car type for rolling stock and the name for other categories', () => {
    expect(firstColumnText({ ...loco, category: 'rolling_stock', carType: 'Boxcar' } as never)).toBe('Boxcar');
    expect(firstColumnText({ ...loco, category: 'structure' } as never)).toBe('Union Pacific 2001');
  });
});
