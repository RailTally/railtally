// @vitest-environment jsdom
// Pre-beta review (2026-12-10): a page whose request fails shows why, with Try again, instead
// of a spinner that never stops; and a file picker takes the same file twice in a row.

import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FileButton } from '../src/components/FileButton.tsx';
import { ReportsPage } from '../src/pages/ReportsPage.tsx';
import { renderApp } from './render.tsx';

describe('load errors', () => {
  it('Reports shows the load error with Try again when its request fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    renderApp(<ReportsPage />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('FileButton', () => {
  it('clears the input after a pick, so the same file can be picked again', () => {
    const picked = vi.fn();
    const { container } = renderApp(
      <FileButton onChange={picked} accept=".zip">
        {(props) => (
          <button type="button" {...props}>
            Choose
          </button>
        )}
      </FileButton>,
    );
    const input = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
    // jsdom can't hold a picked file, so watch what the component writes to the input instead:
    // clearing it is what lets the browser fire change for the same file again.
    const written: string[] = [];
    Object.defineProperty(input, 'value', { get: () => '', set: (v: string) => written.push(v), configurable: true });
    const file = new File(['x'], 'backup.zip', { type: 'application/zip' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    fireEvent.change(input);
    expect(picked).toHaveBeenCalledWith(file);
    expect(written).toEqual(['']);
  });
});
