// @vitest-environment jsdom
// Show mode, a scan nobody knows (the maintainer, 2026-12-16): Add purchase fills the maker and
// product number the barcode's prefix suggests, from the rules in the offline copy, and says they
// were guessed. The community catalog's product for the code fills the row instead when picked.

import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuickAddModal } from '../src/components/ShowPurchases.tsx';
import type { CollectionPrefixRule } from '../src/lib/barcode-guess.ts';
import { renderApp } from './render.tsx';

afterEach(() => vi.unstubAllGlobals());

const RULES: CollectionPrefixRule[] = [
  {
    prefix: '0022899',
    length: 13,
    manufacturerKey: 'mfr:bachmann',
    scaleKeys: [],
    numberStart: 7,
    numberLength: 5,
    numberFormat: null,
    manufacturerId: 'm1',
    manufacturerName: 'Bachmann',
    scaleId: null,
    scaleName: null,
  },
];

const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;

describe('Add purchase from an unknown scan', () => {
  it('fills the maker and number the prefix suggests, offline', async () => {
    renderApp(
      <QuickAddModal
        opened
        collectionId="c1"
        currency="USD"
        onClose={() => undefined}
        initialBarcode="022899136059"
        prefixRules={RULES}
      />,
    );
    expect(await screen.findByText(/guessed from the barcode/)).toBeTruthy();
    expect(value('Maker')).toBe('Bachmann');
    expect(value('Product number')).toBe('13605');
  });

  it('leaves the row empty when no rule matches', async () => {
    renderApp(
      <QuickAddModal
        opened
        collectionId="c1"
        currency="USD"
        onClose={() => undefined}
        initialBarcode="012345678905"
        prefixRules={RULES}
      />,
    );
    await screen.findByDisplayValue('012345678905');
    expect(value('Maker')).toBe('');
    expect(screen.queryByText(/guessed from the barcode/)).toBeNull();
  });

  it("takes the catalog's product when one was picked", async () => {
    renderApp(
      <QuickAddModal
        opened
        collectionId="c1"
        currency="USD"
        onClose={() => undefined}
        initialBarcode="022899136059"
        initialFill={{ name: 'Covered hopper', maker: 'Bachmann', catalogNumber: '13605', category: 'rolling_stock' }}
        prefixRules={RULES}
      />,
    );
    expect(await screen.findByDisplayValue('Covered hopper')).toBeTruthy();
    expect(screen.queryByText(/guessed from the barcode/)).toBeNull();
    expect(screen.getByText(/Filled from the box barcode/)).toBeTruthy();
  });
});
