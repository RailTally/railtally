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
import { IconCamera, IconCameraOff, IconPhoto } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n/index.ts';

// Retail barcodes, plus the Code 128, Code 39 and ITF symbols some makers print their own item
// number in (10-digit Micro-Trains boxes, 2026-12-16).
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf'];
const ZXING_FORMATS = ['EAN-13', 'EAN-8', 'UPC-A', 'UPC-E', 'Code 128', 'Code 39', 'ITF'] as const;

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

let zxingLoaded: Promise<(img: ImageData) => Promise<string | null>> | null = null;

/**
 * zxing-wasm, loaded only when needed, with its .wasm from our own server. Prepared once:
 * preparing again with a new locateFile makes zxing load its WebAssembly again (Antigravity
 * review 2026-12-10).
 */
function zxingReader(): Promise<(img: ImageData) => Promise<string | null>> {
  zxingLoaded ??= (async () => {
    const [{ prepareZXingModule, readBarcodes }, { default: wasmUrl }] = await Promise.all([
      import('zxing-wasm/reader'),
      import('zxing-wasm/reader/zxing_reader.wasm?url'),
    ]);
    let preparedAt = 0;
    // A new locateFile makes zxing forget a failed load, so preparing again retries it.
    const prepare = () => {
      preparedAt = Date.now();
      prepareZXingModule({
        overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) },
      });
    };
    prepare();
    return async (img: ImageData) => {
      const read = async () => {
        const results = await readBarcodes(img, {
          formats: [...ZXING_FORMATS],
          tryHarder: true,
          maxNumberOfSymbols: 1,
        });
        return results.find((r) => r.isValid)?.text ?? null;
      };
      try {
        return await read();
      } catch (err) {
        // The WebAssembly didn't load (offline before the app was cached): load it again and
        // retry this read, at most every few seconds (the live scan reads four frames a second).
        if (Date.now() - preparedAt <= 5000) throw err;
        prepare();
        return await read();
      }
    };
  })();
  // A failed load (offline before the app was cached) may be tried again next time.
  zxingLoaded.catch(() => {
    zxingLoaded = null;
  });
  return zxingLoaded;
}

/** Big photos are shrunk to this many pixels on the long side before reading (fast enough on a phone). */
const PHOTO_MAX = 2000;

/** Reads a retail barcode from a picture file; null when there isn't one it can read. */
export async function readBarcodeFromImage(file: Blob): Promise<string | null> {
  // Turned the way the phone held it (EXIF), shrunk for zxing and the full-size picture let
  // go: a 48-megapixel photo is ~190 MB as pixels (Antigravity review 2026-12-10).
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  let g: CanvasRenderingContext2D | null = null;
  let native: DetectorLike | null = null;
  const canvas = document.createElement('canvas');
  try {
    // The browser's reader gets the full-size picture (a small barcode keeps its detail); if it
    // fails on it (too big for it, say), zxing gets its turn on the smaller copy.
    native = await nativeDetector();
    const found = native
      ? await native.detect(bitmap).then(
          (r) => r[0]?.rawValue,
          () => undefined,
        )
      : undefined;
    if (found) return found;
    const scale = Math.min(1, PHOTO_MAX / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    g = canvas.getContext('2d', { willReadFrequently: true });
    g?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
  try {
    if (native && g) {
      // Then the browser's reader on the smaller copy, in case the full size was too much for it.
      const small = await native.detect(canvas).then(
        (r) => r[0]?.rawValue,
        () => undefined,
      );
      if (small) return small;
    }
    if (!g) return null;
    const zxing = await zxingReader();
    return await zxing(g.getImageData(0, 0, canvas.width, canvas.height));
  } finally {
    canvas.width = 0;
    canvas.height = 0;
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
  // Each opening is one "session": a photo still being read when the window closes (or reopens)
  // must not pass its code on (Codex adversarial review 2026-12-10).
  const session = useRef(0);
  /** A code has already been passed on in this opening (live scan and photo can race). */
  const done = useRef(false);
  const resetPhoto = useRef<() => void>(null);
  const resetPicture = useRef<() => void>(null);
  const deliver = useRef((code: string) => {
    if (done.current) return;
    done.current = true;
    navigator.vibrate?.(60);
    // A box barcode is kept as at most 40 characters.
    detected.current(code.trim().slice(0, 40));
  });

  useEffect(() => {
    session.current += 1;
    done.current = false;
    if (!opened) return;
    setError(null);
    setTyped('');
    setPhotoNote(null);
    setReading(false);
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
            deliver.current(code);
            return;
          }
          if (done.current) return;
          timer = setTimeout(tick, 250);
        };
        tick();
      } catch {
        setError(i18n.t('common:scanner.noCamera'));
      }
    })();
    return () => {
      session.current += 1;
      stopped = true;
      if (timer) clearTimeout(timer);
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
  }, [opened]);

  const fromPhoto = async (file: File | null) => {
    if (!file) return;
    const mine = session.current;
    setPhotoNote(null);
    setReading(true);
    try {
      const code = await readBarcodeFromImage(file);
      if (mine !== session.current) return;
      if (code) {
        deliver.current(code);
      } else {
        setPhotoNote(t('scanner.photoNone'));
      }
    } catch {
      if (mine === session.current) setPhotoNote(t('scanner.photoUnreadable'));
    } finally {
      if (mine === session.current) setReading(false);
      // So the same picture can be picked again.
      resetPhoto.current?.();
      resetPicture.current?.();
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
          <FileButton onChange={(f) => void fromPhoto(f)} accept="image/*" capture="environment" resetRef={resetPhoto}>
            {(props) => (
              <Button {...props} variant="light" leftSection={<IconCamera size={16} />} loading={reading}>
                {t('scanner.photo')}
              </Button>
            )}
          </FileButton>
          {/* Without capture: on Android the button above goes straight to the camera. */}
          <FileButton onChange={(f) => void fromPhoto(f)} accept="image/*" resetRef={resetPicture}>
            {(props) => (
              <Button {...props} variant="subtle" leftSection={<IconPhoto size={16} />} disabled={reading}>
                {t('scanner.picture')}
              </Button>
            )}
          </FileButton>
        </Group>
        {photoNote && (
          <Text size="sm" c="orange" role="status">
            {photoNote}
          </Text>
        )}
        <Group align="flex-end" gap="xs" wrap="nowrap">
          <TextInput
            label={t('scanner.type')}
            inputMode="numeric"
            value={typed}
            onChange={(e) => setTyped(e.currentTarget.value)}
            // A USB scanner types the code and presses Enter: focus starts here (not on the close X, which
            // Enter would press) and Enter uses the code. Not on a touch screen, where focus would raise the keyboard.
            {...(window.matchMedia?.('(pointer: coarse)').matches ? {} : { 'data-autofocus': true })}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              if (e.nativeEvent.isComposing) return;
              // Same rules as the Use button, and only for a plain number: letters would be dropped
              // silently. A refused scan stays selected so the next scan replaces it.
              if (/^\s*\d{8,40}\s*$/.test(typed)) deliver.current(digits);
              else e.currentTarget.select();
            }}
            // A box barcode holds at most 40 characters: refused, not cut short (Codex review of f91b25d).
            error={digits.length > 40 ? t('scanner.tooLong') : undefined}
            style={{ flex: 1 }}
          />
          <Button disabled={digits.length < 8 || digits.length > 40} onClick={() => onDetected(digits)}>
            {t('scanner.use')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
