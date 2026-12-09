// @vitest-environment jsdom
// Missing files (2026-12-09): the warning on Settings → Backups shows only when the server lists
// some, says what each was attached to, and letting them go asks first and sends their ids.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MissingFilesPanel } from '../src/components/MissingFilesPanel.tsx';
import { renderApp } from './render.tsx';

const json = (data: unknown) =>
  Promise.resolve(new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }));

const FILE = {
  attachmentId: 'a1',
  collectionName: 'Trains',
  sha256: 'e'.repeat(64),
  originalFilename: 'receipt.pdf',
  createdAt: Date.UTC(2026, 10, 20),
  inTrash: false,
  uses: [{ target: 'item', label: 'Station' }],
};

describe('the missing files panel', () => {
  it('shows nothing when no file is missing', async () => {
    const fetch = vi.fn(() => json({ files: [] }));
    vi.stubGlobal('fetch', fetch);
    renderApp(<MissingFilesPanel />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/missing/)).toBeNull();
  });

  it('lists a missing file with what uses it, and lets it go after asking', async () => {
    const fetch = vi.fn((url: string, init?: RequestInit) =>
      url.endsWith('/forget') ? json({ forgotten: 1, sent: init?.body }) : json({ files: [FILE] }),
    );
    vi.stubGlobal('fetch', fetch);
    renderApp(<MissingFilesPanel />);
    expect(await screen.findByText('1 photo or file is missing')).toBeTruthy();
    expect(screen.getByText('receipt.pdf')).toBeTruthy();
    expect(screen.getByText(/Trains · item "Station" · added/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Let go…' }));
    expect(await screen.findByText('Let this file go?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Let it go' }));
    await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u).endsWith('/forget'))).toBe(true));
    const sent = fetch.mock.calls.find(([u]) => String(u).endsWith('/forget'))?.[1]?.body;
    expect(JSON.parse(String(sent))).toEqual({ ids: ['a1'] });
  });
});
