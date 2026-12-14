// @vitest-environment jsdom
// A set's piece sold only in the set has no product number of its own (the maintainer, 2026-12-12): the item
// form's tick empties and locks the number and sends soldOnlyInSet.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ItemFormPage } from '../src/pages/ItemFormPage.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

describe('No product number of its own', () => {
  it('locks the number field and sends the flag with no number', async () => {
    const posts: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posts.push({ url, body: JSON.parse(String(init.body)) });
          return json({ error: 'stop' }, 400);
        }
        if (url.includes('/settings'))
          return json({
            settings: {},
            collection: { baseCurrency: 'USD', version: 1 },
            install: { onlineLookup: false, catalogLookup: false, catalogSubmit: false, updateCheck: false },
          });
        return json([]);
      }),
    );
    renderApp(
      <Routes>
        <Route path="/c/:collectionId/items/new" element={<ItemFormPage />} />
      </Routes>,
      '/c/c1/items/new',
    );
    const number = (await screen.findByLabelText(/Product number/)) as HTMLInputElement;
    fireEvent.change(number, { target: { value: '10764' } });
    fireEvent.click(screen.getByLabelText('No product number of its own'));
    expect(number.disabled).toBe(true);
    expect(number.value).toBe('');
    fireEvent.change(screen.getAllByLabelText(/^Name/)[0] as HTMLElement, { target: { value: 'Coach' } });
    fireEvent.click(screen.getByRole('button', { name: /Save|Add item/ }));
    await waitFor(() => expect(posts.length).toBeGreaterThan(0));
    const product = posts.find((p) => p.url.includes('/products'))?.body ?? posts[0]?.body.product;
    expect(product).toMatchObject({ soldOnlyInSet: true, catalogNumber: null });
  });
});
