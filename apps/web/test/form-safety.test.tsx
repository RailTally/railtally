// @vitest-environment jsdom
// Batch C of the web design audit (2026-12-12): unsaved-changes warning and jump to the first
// error on long forms (WD-7), confirmation before one-click deletes (WD-8), and a readable
// load error with Try again (WD-5).

import { TextInput } from '@mantine/core';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { Link, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { InputGuard, type Money, MoneyInput, useInputGuard } from '../src/components/inputs.tsx';
import { LoadError } from '../src/components/LoadError.tsx';
import { useJumpToFirstError, useUnsavedChanges } from '../src/components/UnsavedChanges.tsx';
import { ValueCard } from '../src/components/ValueCard.tsx';
import { ApiError } from '../src/lib/api.ts';
import { renderApp } from './render.tsx';

function Form({ saveTo }: { saveTo?: string }) {
  const [name, setName] = useState('');
  const unsaved = useUnsavedChanges(name !== '');
  return (
    <div>
      {unsaved.prompt}
      <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} />
      <Link to="/elsewhere">go elsewhere</Link>
      {saveTo && (
        <Link to={saveTo} onClick={unsaved.allowLeave}>
          save and leave
        </Link>
      )}
    </div>
  );
}

function renderForm() {
  return renderApp(
    <Routes>
      <Route path="/" element={<Form saveTo="/saved" />} />
      <Route path="/elsewhere" element={<p>elsewhere page</p>} />
      <Route path="/saved" element={<p>saved page</p>} />
    </Routes>,
  );
}

function PriceForm() {
  const [price, setPrice] = useState<Money | null>(null);
  const guard = useInputGuard();
  const unsaved = useUnsavedChanges(price !== null || guard.invalid);
  return (
    <InputGuard value={guard}>
      {unsaved.prompt}
      <MoneyInput label="Price" currency="USD" value={price} onChange={setPrice} />
      <Link to="/elsewhere">go elsewhere</Link>
    </InputGuard>
  );
}

describe('unsaved changes', () => {
  it('counts a half-typed amount on its own as unsaved (it never reaches the form)', async () => {
    renderApp(
      <Routes>
        <Route path="/" element={<PriceForm />} />
        <Route path="/elsewhere" element={<p>elsewhere page</p>} />
      </Routes>,
    );
    fireEvent.change(screen.getByLabelText('Price'), { target: { value: 'abc' } });
    // Not an amount: the form's price stays empty, only the guard knows.
    expect(await screen.findByText(/amount/i)).toBeTruthy();
    fireEvent.click(screen.getByText('go elsewhere'));
    expect(await screen.findByText('Leave without saving?')).toBeTruthy();
  });

  it('lets an unchanged form go without asking', async () => {
    renderForm();
    fireEvent.click(screen.getByText('go elsewhere'));
    expect(await screen.findByText('elsewhere page')).toBeTruthy();
  });

  it('asks before leaving a changed form, and Keep editing stays', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'GP9' } });
    fireEvent.click(screen.getByText('go elsewhere'));
    expect(await screen.findByText('Leave without saving?')).toBeTruthy();
    fireEvent.click(screen.getByText('Keep editing'));
    await waitFor(() => expect(screen.queryByText('Leave without saving?')).toBeNull());
    expect(screen.queryByText('elsewhere page')).toBeNull();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('GP9');
  });

  it('leaves when asked to', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'GP9' } });
    fireEvent.click(screen.getByText('go elsewhere'));
    fireEvent.click(await screen.findByText('Leave without saving'));
    expect(await screen.findByText('elsewhere page')).toBeTruthy();
  });

  it('never asks after saving (allowLeave)', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'GP9' } });
    fireEvent.click(screen.getByText('save and leave'));
    expect(await screen.findByText('saved page')).toBeTruthy();
    expect(screen.queryByText('Leave without saving?')).toBeNull();
  });

  it('still asks after a Ctrl-click on the save link opened a new tab', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'GP9' } });
    fireEvent.click(screen.getByText('save and leave'), { ctrlKey: true });
    fireEvent.click(screen.getByText('go elsewhere'));
    expect(await screen.findByText('Leave without saving?')).toBeTruthy();
  });

  it('asks the browser before the tab closes with changes', () => {
    renderForm();
    const quiet = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(quiet);
    expect(quiet.defaultPrevented).toBe(false);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'GP9' } });
    const changed = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(changed);
    expect(changed.defaultPrevented).toBe(true);
  });
});

function ErrorForm() {
  const [error, setError] = useState<string | null>(null);
  const firstError = useJumpToFirstError();
  return (
    <div ref={firstError.ref}>
      <TextInput label="Maker" />
      <TextInput label="Road number" error={error} />
      <button
        type="button"
        onClick={() => {
          setError('Needs a number');
          firstError.jump();
        }}
      >
        Save
      </button>
    </div>
  );
}

describe('jump to the first error', () => {
  it('focuses the first field marked in red after a failed save', async () => {
    renderApp(<ErrorForm />);
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Road number')));
  });
});

describe('deletes ask first', () => {
  it('deleting a value waits for the confirmation', async () => {
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? 'GET' });
        const body =
          init?.method === 'DELETE'
            ? {}
            : {
                valuations: [
                  {
                    id: 'v1',
                    version: 1,
                    kind: 'market',
                    amountMinor: 12000,
                    currency: 'USD',
                    asOfOn: '2026-12-01',
                    source: 'manual',
                    sourceUrl: null,
                    note: null,
                  },
                ],
              };
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      }),
    );
    renderApp(<ValueCard collectionId="c1" itemId="i1" baseCurrency="USD" canEdit />);
    fireEvent.click(await screen.findByLabelText('Remove this value'));
    expect(await screen.findByText('Delete this value?')).toBeTruthy();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/valuations/v1'))).toBe(true),
    );
  });
});

describe('load errors', () => {
  it('reads out a plain message and offers Try again', async () => {
    const retry = vi.fn();
    renderApp(<LoadError error={new TypeError('Failed to fetch')} retry={retry} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain("This couldn't be loaded");
    expect(alert.textContent).toContain('Could not reach RailTally.');
    expect(alert.textContent).not.toContain('Failed to fetch');
    fireEvent.click(screen.getByText('Try again'));
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  });

  it("shows the server's own reason", () => {
    renderApp(<LoadError error={new ApiError(404, 'not_found', 'That item is not in this collection.', {})} />);
    expect(screen.getByRole('alert').textContent).toContain('That item is not in this collection.');
    expect(screen.queryByText('Try again')).toBeNull();
  });
});
