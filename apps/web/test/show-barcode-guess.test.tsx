// @vitest-environment jsdom
// Show mode, a scan nobody knows (the maintainer, 2026-12-16): Add purchase fills the maker and
// product number the barcode's prefix suggests, from the rules in the offline copy, and says they
// were guessed. The community catalog's product for the code fills the row instead when picked.

import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuickAddModal } from '../src/components/ShowPurchases.tsx';
import type { CollectionPrefixRule } from '../src/lib/barcode-guess.ts';
import type { ShowItem } from '../src/lib/offline.ts';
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

  it('a different code replaces the guess; the same code again keeps it marked (Codex review of f91b25d)', async () => {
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
    await screen.findByText(/guessed from the barcode/);
    const barcode = screen.getByDisplayValue('022899136059');
    fireEvent.change(barcode, { target: { value: '012345678905' } });
    fireEvent.blur(barcode);
    expect(value('Maker')).toBe('');
    expect(value('Product number')).toBe('');
    expect(screen.queryByText(/guessed from the barcode/)).toBeNull();
    fireEvent.change(barcode, { target: { value: '022899136059' } });
    fireEvent.blur(barcode);
    expect(await screen.findByText(/guessed from the barcode/)).toBeTruthy();
    fireEvent.blur(barcode);
    expect(screen.getByText(/guessed from the barcode/)).toBeTruthy();
    expect(value('Product number')).toBe('13605');
    // A number typed over the guess stays through a rescan.
    fireEvent.change(screen.getByLabelText('Product number'), { target: { value: '99' } });
    fireEvent.change(barcode, { target: { value: '022899136059' } });
    fireEvent.blur(barcode);
    expect(value('Product number')).toBe('99');
    expect(value('Maker')).toBe('Bachmann');
  });

  it('keeps only the field you changed when another code comes in (Codex review of 6e10d37)', async () => {
    const known = {
      id: 'i1',
      status: 'owned',
      category: 'rolling_stock',
      isSet: false,
      partOfSetId: null,
      name: 'Boxcar',
      manufacturer: 'Atlas',
      catalogNumber: '5000',
      barcodes: ['00012345678905'],
    } as unknown as ShowItem; // only the fields the row fill reads
    renderApp(
      <QuickAddModal
        opened
        collectionId="c1"
        currency="USD"
        onClose={() => undefined}
        initialBarcode="022899136059"
        prefixRules={RULES}
        items={[known]}
      />,
    );
    await screen.findByText(/guessed from the barcode/);
    fireEvent.change(screen.getByLabelText('Maker'), { target: { value: 'Walthers' } });
    const barcode = screen.getByDisplayValue('022899136059');
    fireEvent.change(barcode, { target: { value: '012345678906' } });
    fireEvent.blur(barcode);
    expect(value('Maker')).toBe('Walthers');
    expect(value('Product number')).toBe('');

    // A known box replaces an untouched guess with what that box holds.
    fireEvent.change(barcode, { target: { value: '022899136059' } });
    fireEvent.blur(barcode);
    expect(value('Product number')).toBe('13605');
    fireEvent.change(barcode, { target: { value: '012345678905' } });
    fireEvent.blur(barcode);
    expect(value('Product number')).toBe('5000');
    expect(value('Maker')).toBe('Walthers');
    expect(screen.queryByText(/guessed from the barcode/)).toBeNull();
  });

  it('keeps what Same again copied when its row gets a code (Codex review of 4f7a5c4)', async () => {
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
    await screen.findByText(/guessed from the barcode/);
    fireEvent.click(screen.getByRole('button', { name: 'Same again' }));
    const second = screen.getAllByLabelText('Box barcode')[1];
    if (!second) throw new Error('Same again added no row');
    fireEvent.change(second, { target: { value: '012345678906' } });
    fireEvent.blur(second);
    const numbers = screen.getAllByLabelText('Product number') as HTMLInputElement[];
    expect(numbers[1]?.value).toBe('13605');
    expect((screen.getAllByLabelText('Maker')[1] as HTMLInputElement).value).toBe('Bachmann');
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
