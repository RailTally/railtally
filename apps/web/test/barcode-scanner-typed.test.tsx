// @vitest-environment jsdom
// A USB barcode scanner types the digits and presses Enter: the typing box has focus when the
// window opens, and Enter uses the code instead of closing the window.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BarcodeScanner } from '../src/components/BarcodeScanner.tsx';
import { renderApp } from './render.tsx';

vi.mock('zxing-wasm/reader', () => ({ prepareZXingModule: vi.fn(), readBarcodes: vi.fn(async () => []) }));
vi.mock('zxing-wasm/reader/zxing_reader.wasm?url', () => ({ default: '/zxing_reader.wasm' }));

describe('typing box in the scanner window', () => {
  it('has focus on open and Enter uses a 8-40 digit code', async () => {
    const onDetected = vi.fn();
    const onClose = vi.fn();
    renderApp(<BarcodeScanner opened onClose={onClose} onDetected={onDetected} />);
    const box = await screen.findByLabelText(/type|enter/i);
    await waitFor(() => expect(document.activeElement).toBe(box));
    fireEvent.change(box, { target: { value: '123' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onDetected).not.toHaveBeenCalled();
    // The refused scan is selected, so the next scan replaces it.
    expect((box as HTMLInputElement).selectionEnd).toBe(3);
    fireEvent.change(box, { target: { value: '012345678905' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onDetected).toHaveBeenCalledWith('012345678905');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not use a code with letters in it', async () => {
    const onDetected = vi.fn();
    renderApp(<BarcodeScanner opened onClose={vi.fn()} onDetected={onDetected} />);
    const box = await screen.findByLabelText(/type|enter/i);
    fireEvent.change(box, { target: { value: 'AB12345678' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onDetected).not.toHaveBeenCalled();
  });
});
