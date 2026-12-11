// @vitest-environment jsdom
// Barcode by photo (roadmap 5.2, step 4): works without the live camera, and a code read from
// a photo goes through the same hint path as a live scan.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BarcodeScanner } from '../src/components/BarcodeScanner.tsx';
import { renderApp } from './render.tsx';

function stubPicture(found: string[]) {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 4000, height: 3000, close: vi.fn() })),
  );
  vi.stubGlobal(
    'BarcodeDetector',
    class {
      static async getSupportedFormats() {
        return ['ean_13', 'upc_a'];
      }
      async detect() {
        return found.map((rawValue) => ({ rawValue }));
      }
    },
  );
}

function photoInput() {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement | null;
  if (!input) throw new Error('no file input');
  return input;
}

describe('BarcodeScanner: photo of the barcode', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('offers the photo when the live camera is not available, and asks the back camera', async () => {
    renderApp(<BarcodeScanner opened onClose={() => {}} onDetected={() => {}} />);
    expect(await screen.findByText(/live camera isn't available/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Take a photo of the barcode/ })).toBeTruthy();
    const input = photoInput();
    expect(input.accept).toBe('image/*');
    expect(input.getAttribute('capture')).toBe('environment');
  });

  it('passes a code read from the photo on, like a live scan', async () => {
    stubPicture(['0123456789012']);
    const onDetected = vi.fn();
    renderApp(<BarcodeScanner opened onClose={() => {}} onDetected={onDetected} />);
    await screen.findByRole('button', { name: /Take a photo of the barcode/ });
    fireEvent.change(photoInput(), { target: { files: [new File(['x'], 'box.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(onDetected).toHaveBeenCalledWith('0123456789012'));
  });

  it('says so when the photo has no barcode it can read', async () => {
    stubPicture([]);
    const onDetected = vi.fn();
    renderApp(<BarcodeScanner opened onClose={() => {}} onDetected={onDetected} />);
    await screen.findByRole('button', { name: /Take a photo of the barcode/ });
    fireEvent.change(photoInput(), { target: { files: [new File(['x'], 'box.jpg', { type: 'image/jpeg' })] } });
    expect(await screen.findByText(/No barcode found in that photo/)).toBeTruthy();
    expect(onDetected).not.toHaveBeenCalled();
  });

  it('says so when the picture cannot be opened', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw new Error('bad image');
      }),
    );
    renderApp(<BarcodeScanner opened onClose={() => {}} onDetected={() => {}} />);
    await screen.findByRole('button', { name: /Take a photo of the barcode/ });
    fireEvent.change(photoInput(), { target: { files: [new File(['x'], 'notes.txt', { type: 'image/jpeg' })] } });
    expect(await screen.findByText(/couldn't be opened/)).toBeTruthy();
  });
});
