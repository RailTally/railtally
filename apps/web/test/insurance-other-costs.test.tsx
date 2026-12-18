// @vitest-environment jsdom
// The insurance page's other costs (2026-12-18): with spend tracking on, expense lines show as
// an "Other costs" row added to the total, and switching them off asks for the report without.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InsurancePage } from '../src/pages/InsurancePage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

const totals = (items: number, totalMinor: number) => ({
  items,
  byKind: { replacement: { totalMinor, valued: 0, atCost: items, none: 0 } },
});

function serve(spendOn: boolean) {
  const summaries: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.includes('/settings'))
        return json({
          settings: { 'spend_tracking.enabled': spendOn },
          collection: { baseCurrency: 'USD', version: 1, units: 'imperial', name: 'Mine' },
          install: {},
        });
      if (url.includes('/export/insurance-summary')) {
        summaries.push(url);
        const other = !url.includes('other=0') && spendOn;
        return json({
          currency: 'USD',
          kinds: ['replacement'],
          totals: totals(1, 3000),
          byCategory: { rolling_stock: totals(1, 3000) },
          otherCosts: { included: other, count: other ? 1 : 0, totalMinor: other ? 87500 : 0, leftOut: 0 },
          grandTotalMinor: { replacement: other ? 90500 : 3000 },
          photos: 0,
          receipts: 0,
        });
      }
      return new Promise<Response>(() => undefined);
    }),
  );
  renderApp(
    <Routes>
      <Route path="/c/:collectionId/insurance" element={<InsurancePage />} />
    </Routes>,
    '/c/c1/insurance',
  );
  return summaries;
}

describe('Insurance page other costs', () => {
  it('adds other costs to the total, and leaves them out when switched off', async () => {
    const summaries = serve(true);
    expect(await screen.findByText('Other costs')).toBeTruthy();
    expect(screen.getByText('$905.00')).toBeTruthy();

    fireEvent.click(screen.getByRole('switch', { name: /Include other costs/ }));
    await waitFor(() => expect(summaries.some((u) => u.includes('other=0'))).toBe(true));
    await waitFor(() => expect(screen.queryByText('Other costs')).toBeNull());
    expect(screen.getAllByText('$30.00').length).toBeGreaterThan(0);
  });

  it("doesn't offer the switch when spend tracking is off", async () => {
    serve(false);
    expect(await screen.findAllByText('$30.00')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: /Include other costs/ })).toBeNull();
  });
});
