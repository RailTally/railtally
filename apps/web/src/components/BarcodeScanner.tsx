// Barcode scanning (roadmap 3.5, decided 2026-11-27): the phone's back camera, read with the
// browser's own BarcodeDetector where there is one (Android Chrome), else zxing-wasm
// (iPhone Safari, Firefox). The zxing WebAssembly file ships with the app (never the
// library's default CDN), so it works offline once the app is cached. Typing the numbers
// is always possible too (no camera, or a scuffed label).
//
// A scan is a hint, not proof: jewel cases get swapped. Callers show what the code belongs
// to and ask the user to check the item inside.
//
// "Take a photo" (roadmap 5.2, step 4) reads the barcode from a still picture instead: it works
// without the live camera (plain http, camera refused) and with a picture already on the
// device. The picture is read in the browser and never sent anywhere.

import { Alert, Button, FileButton, Group, Modal, Stack, Text, TextInput } from '@mantine/core';
import { IconCameraOff, IconPhoto } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n/index.ts';

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
const ZXING_FORMATS = ['EAN-13', 'EAN-8', 'UPC-A', 'UPC-E'] as const;

interface DetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}

/** The browser's detector, if it supports retail barcodes. */
async function nativeDetector(): Promise<DetectorLike | null> {
  const Ctor = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => DetectorLike })
    .BarcodeDetector;
  if (!Ctor) return null;
  try {
    const supported: string[] =
      (await (Ctor as unknown as { getSupportedFormats?: () => Promise<string[]> }).getSupportedFormats?.()) ?? FORMATS;
    const formats = FORMATS.filter((f) => supported.includes(f));
    return formats.length ? new Ctor({ formats }) : null;
  } catch {
    return null;
  }
}

/** zxing-wasm, loaded only when needed, with its .wasm from our own server. */
async function zxingReader(): Promise<(img: ImageData) => Promise<string | null>> {
  const [{ prepareZXingModule, readBarcodes }, { default: wasmUrl }] = await Promise.all([
    import('zxing-wasm/reader'),
    import('zxing-wasm/reader/zxing_reader.wasm?url'),
  ]);
  prepareZXingModule({
    overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) },
  });
  return async (img) => {
    const results = await readBarcodes(img, { formats: [...ZXING_FORMATS], tryHarder: true, maxNumberOfSymbols: 1 });
    return results.find((r) => r.isValid)?.text ?? null;
  };
}

/** Big photos are shrunk to this many pixels on the long side before reading (fast enough on a phone). */
const PHOTO_MAX = 2000;

/** Reads a retail barcode from a picture file; null when there isn't one it can read. */
export async function readBarcodeFromImage(file: Blob): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  try {
    const native = await nativeDetector();
    if (native) {
      const found = (await native.detect(bitmap))[0]?.rawValue;
      if (found) return found;
    }
    const scale = Math.min(1, PHOTO_MAX / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const g = canvas.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const zxing = await zxingReader();
    return await zxing(g.getImageData(0, 0, canvas.width, canvas.height));
  } finally {
    bitmap.close();
  }
}

export function BarcodeScanner({
  opened,
  onClose,
  onDetected,
  title,
}: {
  opened: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
  title?: string;
}) {
  const { t } = useTranslation();
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  // Callers pass a new function each render; keep the camera running across those.
  const detected = useRef(onDetected);
  detected.current = onDetected;

  useEffect(() => {
    if (!opened) return;
    setError(null);
    setTyped('');
    setPhotoNote(null);
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
          audio: false,
        });
        // Closed while the browser was still asking for the camera: the cleanup below ran
        // before there was a stream to stop, so stop it here (L2 review A7).
        if (stopped || !video.current) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        video.current.srcObject = stream;
        await video.current.play();
        const native = await nativeDetector();
        const zxing = native ? null : await zxingReader();
        const canvas = document.createElement('canvas');
        const tick = async () => {
          if (stopped || !video.current) return;
          const v = video.current;
          let code: string | null = null;
          try {
            if (native) {
              code = (await native.detect(v))[0]?.rawValue ?? null;
            } else if (zxing && v.videoWidth) {
              canvas.width = v.videoWidth;
              canvas.height = v.videoHeight;
              const g = canvas.getContext('2d', { willReadFrequently: true });
              g?.drawImage(v, 0, 0);
              const img = g?.getImageData(0, 0, canvas.width, canvas.height);
              code = img ? await zxing(img) : null;
            }
          } catch {
            // a frame that can't be read: try the next one
          }
          if (code && !stopped) {
            navigator.vibrate?.(60);
            detected.current(code);
            return;
          }
          timer = setTimeout(tick, 250);
        };
        tick();
      } catch {
        setError(i18n.t('common:scanner.noCamera'));
      }
    })();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
  }, [opened]);

  const fromPhoto = async (file: File | null) => {
    if (!file) return;
    setPhotoNote(null);
    setReading(true);
    try {
      const code = await readBarcodeFromImage(file);
      if (code) {
        navigator.vibrate?.(60);
        onDetected(code);
      } else {
        setPhotoNote(t('scanner.photoNone'));
      }
    } catch {
      setPhotoNote(t('scanner.photoUnreadable'));
    } finally {
      setReading(false);
    }
  };

  const digits = typed.replace(/\D+/g, '');
  return (
    <Modal opened={opened} onClose={onClose} title={title ?? t('scanner.title')} size="lg">
      <Stack gap="sm">
        {error ? (
          <Alert color="gray" icon={<IconCameraOff size={18} />}>
            {error}
          </Alert>
        ) : (
          <>
            <video
              ref={video}
              playsInline
              muted
              style={{ width: '100%', maxHeight: '50vh', objectFit: 'cover', borderRadius: 8, background: '#000' }}
            />
            <Text size="xs" c="dimmed">
              {t('scanner.hold')}
            </Text>
          </>
        )}
        <Group gap="xs">
          <FileButton onChange={(f) => void fromPhoto(f)} accept="image/*" capture="environment">
            {(props) => (
              <Button {...props} variant="light" leftSection={<IconPhoto size={16} />} loading={reading}>
                {t('scanner.photo')}
              </Button>
            )}
          </FileButton>
        </Group>
        {photoNote && (
          <Text size="sm" c="orange.8" role="status">
            {photoNote}
          </Text>
        )}
        <Group align="flex-end" gap="xs" wrap="nowrap">
          <TextInput
            label={t('scanner.type')}
            inputMode="numeric"
            value={typed}
            onChange={(e) => setTyped(e.currentTarget.value)}
            style={{ flex: 1 }}
          />
          <Button disabled={digits.length < 8} onClick={() => onDetected(digits)}>
            {t('scanner.use')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
