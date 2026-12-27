// @vitest-environment jsdom
// Reports → Spending (2026-12-19): each year (and "Date not known") links to a list of what is in
// it, and the list's undated items go to their edit page.

import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReportsPage } from '../src/pages/ReportsPage.tsx';
import { SpendingDetailPage } from '../src/pages/SpendingDetailPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

const period = (year: number | null, itemsMinor: number, extra = {}) => ({
  year,
  itemsMinor,
  partsMinor: 0,
  expensesMinor: 0,
  workMinor: 0,
  serviceMinor: 0,
  otherMinor: 0,
  spentMinor: itemsMinor,
  stillOwedMinor: 0,
  salesMinor: 0,
  expenseCategories: [],
  ...extra,
});

describe('Spending detail', () => {
  it('links each year and "Date not known" to its list, and explains the all-time total', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/reports/spending'))
          return json({
            baseCurrency: 'USD',
            years: [
              period(2025, 1000, { expensesMinor: 500, spentMinor: 1500, stillOwedMinor: 300 }),
              period(null, 2000),
            ],
            allTime: period(null, 3000, { expensesMinor: 500, spentMinor: 3500, stillOwedMinor: 300 }),
            leftOut: 0,
          });
        return new Promise<Response>(() => undefined);
      }),
    );
    renderApp(
      <Routes>
        <Route path="/c/:collectionId/reports" element={<ReportsPage />} />
      </Routes>,
      '/c/c1/reports?tab=spending',
    );
    const link = await screen.findByRole('link', { name: /Date not known/ });
    expect(link.getAttribute('href')).toBe('/c/c1/reports/spending/none');
    expect(screen.getByRole('link', { name: /: 2025/ }).getAttribute('href')).toBe('/c/c1/reports/spending/2025');
    expect(screen.getByRole('link', { name: /All time/ }).getAttribute('href')).toBe('/c/c1/reports/spending/all');
    expect(screen.getByText('All time: Items $30.00 + Expenses $5.00 = $35.00 spent.')).toBeTruthy();
    expect(screen.getByText(/Spent less what's still owed: \$32\.00/)).toBeTruthy();
  });

  it('lists the undated items, and shows a year-only date as the year', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/reports/spending/none'))
          return json({
            baseCurrency: 'USD',
            year: null,
            all: false,
            totalMinor: 4600,
            rows: [
              {
                origin: 'item',
                kind: 'item',
                date: null,
                datePrecision: 'day',
                amountMinor: 4500,
                itemId: 'i1',
                itemName: 'Hopper #42',
                orderId: null,
                orderLabel: null,
                description: null,
                expenseCategory: null,
              },
              {
                origin: 'item',
                kind: 'item',
                date: '2025-01-01',
                datePrecision: 'year',
                amountMinor: 100,
                itemId: 'i2',
                itemName: 'Boxcar',
                orderId: null,
                orderLabel: null,
                description: null,
                expenseCategory: null,
              },
            ],
          });
        return new Promise<Response>(() => undefined);
      }),
    );
    renderApp(
      <Routes>
        <Route path="/c/:collectionId/reports/spending/:year" element={<SpendingDetailPage />} />
      </Routes>,
      '/c/c1/reports/spending/none',
    );
    const item = await screen.findByRole('link', { name: 'Hopper #42' });
    expect(item.getAttribute('href')).toBe('/c/c1/items/i1');
    expect(screen.getAllByText('$45.00').length).toBe(1);
    // A year-only date shows as the year, not as January 1.
    expect(screen.getByText('2025')).toBeTruthy();
    expect(screen.getByText(/paid work with no date done/)).toBeTruthy();
    expect(screen.getAllByText('Price on the item')).toHaveLength(2);
  });
});
