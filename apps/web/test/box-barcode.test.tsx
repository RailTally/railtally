// @vitest-environment jsdom
// A maker's own code saved from a box scan (a 10-digit Micro-Trains number) shows in the
// Barcodes panel with a readable label, not as "MFR_SKU".

import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BoxBarcode } from '../src/components/BoxBarcode.tsx';
import { renderApp } from './render.tsx';

describe('Barcodes panel', () => {
  it("lists a maker's code next to UPCs", () => {
    renderApp(
      <BoxBarcode
        collectionId="c"
        itemId="i"
        version={1}
        boxBarcode={null}
        hasProduct
        productBarcodes={[
          { kind: 'upc', value: '002100385001' },
          { kind: 'mfr_sku', value: '0210038800' },
          { kind: 'retailer_sku', value: 'SHOP-1' },
        ]}
        canEdit={false}
        onChanged={() => {}}
      />,
    );
    expect(screen.getByText('UPC 002100385001')).toBeTruthy();
    expect(screen.getByText("Maker's code 0210038800")).toBeTruthy();
    expect(screen.queryByText(/SHOP-1/)).toBeNull();
  });
});
