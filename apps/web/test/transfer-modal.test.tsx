// @vitest-environment jsdom
// Move or give away (Antigravity review of A1): the check is asked afresh each time the dialog
// opens, and a 409 from saving the file refreshes it, so "close it and try again" works.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { TransferModal } from '../src/components/TransferModal.tsx';
import { renderApp } from './render.tsx';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function Harness() {
  const [opened, setOpened] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpened((o) => !o)}>
        toggle
      </button>
      <TransferModal
        opened={opened}
        collectionId="c1"
        items={[{ id: 'car1', displayName: 'Boxcar' }]}
        onClose={() => setOpened(false)}
      />
    </>
  );
}

function stub() {
  const calls = { check: 0, file: 0 };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/items/transfer-check')) {
        calls.check++;
        return json({
          problems: [],
          loads: calls.file === 0 ? [{ id: 'load1', displayName: 'Pipes', roadNumber: null }] : [],
        });
      }
      if (url.endsWith('/items/transfer-export')) {
        calls.file++;
        return json(
          { error: 'conflict', message: 'The loads riding on these cars changed. Close it and try again.' },
          409,
        );
      }
      if (url.includes('/collections')) return json([]);
      return new Promise<Response>(() => undefined);
    }),
  );
  return calls;
}

describe('Move or give away', () => {
  it('asks the check afresh when the dialog opens again, even within the freshness window', async () => {
    const calls = stub();
    renderApp(<Harness />, '/', 15_000);
    await waitFor(() => expect(calls.check).toBe(1));
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('toggle'));
    await waitFor(() => expect(calls.check).toBe(2));
  });

  it('refreshes the check after a 409 from saving the file', async () => {
    const calls = stub();
    renderApp(<Harness />, '/', 15_000);
    fireEvent.click(await screen.findByText('As a file for another RailTally'));
    expect(await screen.findByText(/Take along the load riding on it/)).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Save the file' }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(calls.file).toBe(1));
    expect(await screen.findByText(/The loads riding on these cars changed/)).toBeTruthy();
    // The check is asked again, and now shows no load riding along.
    await waitFor(() => expect(screen.queryByText(/Take along the load riding on it/)).toBeNull());
  });
});
