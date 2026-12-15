// @vitest-environment jsdom
// Bulk edit keeps the items list's owner filter (Codex adversarial review of FS1): in a club
// collection, editing one member's For sale list must not load other members' items.

import { waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BulkEditPage } from '../src/pages/BulkEditPage.tsx';
import { renderApp } from './render.tsx';

describe('bulk edit', () => {
  it('asks only for the chosen owner’s items', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        urls.push(String(url));
        return new Promise(() => undefined);
      }),
    );
    renderApp(<BulkEditPage />, '/items/bulk?view=for_sale&owner=member-7');
    await waitFor(() => expect(urls.some((u) => u.includes('/items?'))).toBe(true));
    const list = new URL(urls.find((u) => u.includes('/items?')) ?? '', 'http://localhost');
    expect(list.searchParams.get('ownerMemberId')).toBe('member-7');
    expect(list.searchParams.get('forSale')).toBe('true');
  });
});
