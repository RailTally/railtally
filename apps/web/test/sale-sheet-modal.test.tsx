// @vitest-environment jsdom
// Sale sheet dialog (Codex adversarial review of FS2): Copy never copies text made from an older
// form, and the text is fetched afresh each time the dialog opens.

import { onlineManager } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaleSheetModal } from '../src/components/SaleSheetModal.tsx';
import { renderApp } from './render.tsx';

const COLLECTION = '0193a1b2-0000-7000-8000-000000000001';

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('railtally.saleSheet', JSON.stringify({ title: '', contact: 'Call Pat', paper: 'letter' }));
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(() => Promise.resolve()) },
    configurable: true,
  });
});

/** Answers the text request with the contact line it was asked for, so stale text is visible. */
function stubText() {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      calls.push(url);
      const contact = new URL(url, 'http://localhost').searchParams.get('contact') ?? '(none)';
      return Promise.resolve(new Response(`SD40-2 $75.00\n${contact}`, { status: 200 }));
    }),
  );
  return calls;
}

/** Opens and closes the dialog the way the For sale tab does. */
function Toggle() {
  const [opened, setOpened] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpened((o) => !o)}>
        toggle
      </button>
      <SaleSheetModal
        opened={opened}
        collectionId={COLLECTION}
        collectionName="Trains"
        filters={{}}
        onClose={() => {}}
      />
    </>
  );
}

afterEach(() => onlineManager.setOnline(true));

describe('sale sheet dialog', () => {
  it('turns Copy off while a change to the form is still on its way', async () => {
    stubText();
    renderApp(
      <SaleSheetModal opened collectionId={COLLECTION} collectionName="Trains" filters={{}} onClose={() => {}} />,
    );
    const copy = await screen.findByRole('button', { name: 'Copy text' });
    await waitFor(() => expect((copy as HTMLButtonElement).disabled).toBe(false));

    fireEvent.change(screen.getByLabelText(/Contact line/), { target: { value: '' } });
    // The text on screen still has the old contact line: copying it now would be wrong.
    expect((copy as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() =>
      expect((screen.getByRole('textbox', { name: /Text version/ }) as HTMLTextAreaElement).value).toBe(
        'SD40-2 $75.00\n(none)',
      ),
    );
    await waitFor(() => expect((copy as HTMLButtonElement).disabled).toBe(false));
  });

  it('fetches the text again each time the dialog opens', async () => {
    const calls = stubText();
    // The app keeps answers fresh for 15 seconds; this one must be fetched again anyway.
    renderApp(<Toggle />, '/', 15_000);
    await waitFor(() => expect(calls).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'toggle', hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'toggle', hidden: true }));
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it('keeps Copy off when the dialog reopens offline with an older answer', async () => {
    stubText();
    renderApp(<Toggle />, '/', 15_000);
    const copy = await screen.findByRole('button', { name: 'Copy text' });
    await waitFor(() => expect((copy as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'toggle', hidden: true }));
    onlineManager.setOnline(false);
    fireEvent.click(screen.getByRole('button', { name: 'toggle', hidden: true }));
    const again = await screen.findByRole('button', { name: 'Copy text' });
    await waitFor(() => expect((again as HTMLButtonElement).disabled).toBe(true));
  });
});
