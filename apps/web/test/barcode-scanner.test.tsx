// @vitest-environment jsdom
// Barcode by photo (roadmap 5.2, step 4): works without the live camera, and a code read from
// a photo goes through the same hint path as a live scan.

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BarcodeScanner } from '../src/components/BarcodeScanner.tsx';
import { renderApp } from './render.tsx';

// zxing itself is tested by its authors; here it stands in, to see the photo reaches it.
const zxingRead = vi.hoisted(() => vi.fn(async () => [] as { isValid: boolean; text: string }[]));
vi.mock('zxing-wasm/reader', () => ({ prepareZXingModule: vi.fn(), readBarcodes: zxingRead }));
vi.mock('zxing-wasm/reader/zxing_reader.wasm?url', () => ({ default: '/zxing_reader.wasm' }));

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

function Harness({ onDetected }: { onDetected: (code: string) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen((o) => !o)}>
        toggle
      </button>
      <BarcodeScanner opened={open} onClose={() => {}} onDetected={onDetected} />
    </>
  );
}

function photoInput() {
  const input = document.querySelector('input[type="file"][capture]') as HTMLInputElement | null;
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
    // And one for a picture already on the device (Android's camera button skips the gallery).
    expect(screen.getByRole('button', { name: /Choose a picture/ })).toBeTruthy();
    expect(document.querySelectorAll('input[type="file"]:not([capture])')).toHaveLength(1);
  });

  it('passes a code read from the photo on, like a live scan', async () => {
    stubPicture(['0123456789012']);
    const onDetected = vi.fn();
    renderApp(<BarcodeScanner opened onClose={() => {}} onDetected={onDetected} />);
    await screen.findByRole('button', { name: /Take a photo of the barcode/ });
    fireEvent.change(photoInput(), { target: { files: [new File(['x'], 'box.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(onDetected).toHaveBeenCalledWith('0123456789012'));
    // Turned the way the phone held it.
    expect(createImageBitmap).toHaveBeenCalledWith(expect.any(File), { imageOrientation: 'from-image' });
    expect(onDetected).toHaveBeenCalledTimes(1);
  });

  it('drops a photo still being read when the window closes and reopens', async () => {
    let finish: (v: { rawValue: string }[]) => void = () => {};
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 100, height: 100, close: vi.fn() })),
    );
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        static async getSupportedFormats() {
          return ['ean_13'];
        }
        detect() {
          return new Promise((r) => {
            finish = r;
          });
        }
      },
    );
    const onDetected = vi.fn();
    renderApp(<Harness onDetected={onDetected} />);
    await screen.findByRole('button', { name: /Take a photo of the barcode/ });
    fireEvent.change(photoInput(), { target: { files: [new File(['x'], 'box.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(createImageBitmap).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('toggle'));
    await screen.findByRole('button', { name: /Take a photo of the barcode/ });
    finish([{ rawValue: '0123456789012' }]);
    await new Promise((r) => setTimeout(r, 50));
    expect(onDetected).not.toHaveBeenCalled();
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

  it('reads it with zxing when the browser reader fails on the picture', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 100, height: 100, close: vi.fn() })),
    );
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        static async getSupportedFormats() {
          return ['ean_13'];
        }
        async detect(): Promise<never> {
          throw new Error('detector broke');
        }
      },
    );
    // jsdom has no canvas: a stand-in 2D context, to see the shrunk copy reach zxing.
    const drawn: number[][] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          drawImage: (_b: unknown, _x: number, _y: number, w: number, h: number) => drawn.push([w, h]),
          getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
        }) as unknown as CanvasRenderingContext2D,
    );
    zxingRead.mockResolvedValueOnce([{ isValid: true, text: '0123456789012' }]);
    const onDetected = vi.fn();
    renderApp(<BarcodeScanner opened onClose={() => {}} onDetected={onDetected} />);
    await screen.findByRole('button', { name: /Take a photo of the barcode/ });
    fireEvent.change(photoInput(), { target: { files: [new File(['x'], 'box.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(onDetected).toHaveBeenCalledWith('0123456789012'));
    expect(drawn).toEqual([[100, 100]]);
    vi.restoreAllMocks();
  });

  it('tries the browser reader on the smaller copy when the full size is too much for it', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 8000, height: 6000, close: vi.fn() })),
    );
    vi.stubGlobal(
      'BarcodeDetector',
      class {
        static async getSupportedFormats() {
          return ['ean_13'];
        }
        async detect(source: unknown) {
          if (!(source instanceof HTMLCanvasElement)) throw new Error('too big');
          return [{ rawValue: '0123456789012' }];
        }
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ({ drawImage: () => {}, getImageData: () => ({}) }) as unknown as CanvasRenderingContext2D,
    );
    const onDetected = vi.fn();
    renderApp(<BarcodeScanner opened onClose={() => {}} onDetected={onDetected} />);
    await screen.findByRole('button', { name: /Take a photo of the barcode/ });
    fireEvent.change(photoInput(), { target: { files: [new File(['x'], 'box.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(onDetected).toHaveBeenCalledWith('0123456789012'));
    expect(zxingRead).not.toHaveBeenCalled();
    vi.restoreAllMocks();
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
