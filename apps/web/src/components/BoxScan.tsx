// Scan a box on a new item (the maintainer, 2026-12-16; quick add 2026-12-17): the code waits on
// the item as its box barcode (a hint, CLAUDE.md 3.5); the community catalog is searched for it,
// and failing that its prefix suggests a maker, scale and product number for the empty fields.
// Shared by the full new item form and the order's quick add.
//
// A new scan or "Don't keep this barcode" ignores lookups still running for the old scan and
// takes back what its guess filled in, where nobody changed it since (Codex review of c1da3fc).

import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import { IconBarcode } from '@tabler/icons-react';
import { type ReactNode, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, inCollection } from '../lib/api.ts';
import { BarcodeScanner } from './BarcodeScanner.tsx';

/** The fields a prefix guess may fill. */
export interface GuessFields {
  manufacturerId: string | null;
  scaleId: string | null;
  catalogNumber: string;
}

/** GET …/catalog/barcode-guess: a maker (and scale, number) a code's prefix suggests. */
interface BarcodeGuessAnswer {
  manufacturerId: string;
  scaleId: string | null;
  productNumber: string | null;
}

export interface BoxScan {
  boxBarcode: string | null;
  /** The last guess filled something in (shown as "guessed, check them"). */
  guessed: boolean;
  scanning: boolean;
  setScanning: (on: boolean) => void;
  scanned: (code: string) => Promise<void>;
  forget: () => void;
  /**
   * The form's fields now come from elsewhere (a catalog entry was picked): the guess is no longer
   * taken back by a new scan or Don't keep (Antigravity review of 2911f93).
   */
  keepFields: () => void;
}

export function useBoxScan({
  collectionId,
  lookupOn,
  fields,
  setFields,
  defaultScale,
  onCatalogHit,
  onNewScan,
}: {
  collectionId: string;
  /** The install's catalog lookups switch: off, the code is only kept. */
  lookupOn: boolean;
  /** The form's values as they are now. */
  fields: GuessFields;
  setFields: (patch: Partial<GuessFields>) => void;
  /** The collection's default scale: nobody picked it, so a guess may replace it. */
  defaultScale: string | null;
  /** The catalog has products with this barcode: open its search with the code. */
  onCatalogHit: (code: string) => void;
  /** A scan was replaced or forgotten (to untick what was confirmed for the old one). */
  onNewScan?: () => void;
}): BoxScan {
  const [scanning, setScanning] = useState(false);
  const [boxBarcode, setBoxBarcode] = useState<string | null>(null);
  const [guessed, setGuessed] = useState(false);
  // Which scan is current: a lookup for an earlier scan (or one forgotten) must not fill the form.
  const seq = useRef(0);
  // What the guess put in the form, so a new scan or Forget takes back what nobody changed.
  const applied = useRef<(GuessFields & { scaleWas: string | null }) | null>(null);
  // The form as it is now, for a guess that arrives after an await.
  const now = useRef(fields);
  now.current = fields;

  const takeBack = () => {
    const was = applied.current;
    applied.current = null;
    setGuessed(false);
    if (!was) return;
    const s = now.current;
    const patch: Partial<GuessFields> = {};
    if (was.manufacturerId && s.manufacturerId === was.manufacturerId) patch.manufacturerId = null;
    if (was.scaleId && s.scaleId === was.scaleId) patch.scaleId = was.scaleWas;
    if (was.catalogNumber && s.catalogNumber === was.catalogNumber) patch.catalogNumber = '';
    if (Object.keys(patch).length > 0) {
      setFields(patch);
      now.current = { ...s, ...patch };
    }
  };

  const forget = () => {
    seq.current += 1;
    onNewScan?.();
    takeBack();
    setBoxBarcode(null);
  };

  const scanned = async (code: string) => {
    const mine = ++seq.current;
    const current = () => mine === seq.current;
    setScanning(false);
    onNewScan?.();
    takeBack();
    setBoxBarcode(code);
    // Only a plain 8-14 digit barcode is looked up: a Code 128/39 code with letters is a maker's
    // code, and the catalog search box would read anything else as a product number.
    if (!lookupOn || !/^\d{8,14}$/.test(code)) return;
    const q = encodeURIComponent(code);
    try {
      const found = await api<{ items: unknown[] }>(inCollection(collectionId, `/catalog/search?barcode=${q}`));
      if (!current()) return;
      if (found.items.length > 0) {
        onCatalogHit(code);
        return;
      }
      const { guess } = await api<{ guess: BarcodeGuessAnswer | null }>(
        inCollection(collectionId, `/catalog/barcode-guess?code=${q}`),
      );
      if (!guess || !current()) return;
      // Only empty fields (and the collection's default scale, which nobody picked).
      const s = now.current;
      const filled: GuessFields & { scaleWas: string | null } = {
        manufacturerId: s.manufacturerId ? null : guess.manufacturerId,
        scaleId:
          guess.scaleId && (!s.scaleId || s.scaleId === defaultScale) && guess.scaleId !== s.scaleId
            ? guess.scaleId
            : null,
        scaleWas: s.scaleId,
        catalogNumber: s.catalogNumber.trim() ? '' : (guess.productNumber ?? ''),
      };
      // Nothing filled in (every field already had a value): no "guessed" note either.
      if (!filled.manufacturerId && !filled.scaleId && !filled.catalogNumber) return;
      const patch: Partial<GuessFields> = {};
      if (filled.manufacturerId) patch.manufacturerId = filled.manufacturerId;
      if (filled.scaleId) patch.scaleId = filled.scaleId;
      if (filled.catalogNumber) patch.catalogNumber = filled.catalogNumber;
      applied.current = filled;
      setFields(patch);
      now.current = { ...s, ...patch };
      setGuessed(true);
    } catch {
      // The catalog didn't answer: the scan is still kept as the box barcode.
    }
  };

  const keepFields = () => {
    applied.current = null;
    setGuessed(false);
  };

  return { boxBarcode, guessed, scanning, setScanning, scanned, forget, keepFields };
}

/** The Scan a box button. */
export function BoxScanButton({ scan }: { scan: BoxScan }) {
  const { t } = useTranslation('items');
  return (
    <Button size="xs" variant="light" leftSection={<IconBarcode size={14} />} onClick={() => scan.setScanning(true)}>
      {t('form.scanBox')}
    </Button>
  );
}

/** The scanned code (and guess) under the form's top, with "Don't keep this barcode"; plus the scanner. */
export function BoxScanNote({ scan, children }: { scan: BoxScan; children?: ReactNode }) {
  const { t } = useTranslation('items');
  return (
    <>
      {scan.boxBarcode && (
        <Alert color="brass" variant="light" icon={<IconBarcode size={18} />}>
          <Stack gap={6}>
            <Text size="sm">{t('form.boxScanned', { code: scan.boxBarcode })}</Text>
            {scan.guessed && <Text size="sm">{t('form.fromPrefix')}</Text>}
            {children}
            <Group>
              <Button size="xs" variant="subtle" onClick={scan.forget}>
                {t('form.forgetScan')}
              </Button>
            </Group>
          </Stack>
        </Alert>
      )}
      <BarcodeScanner
        opened={scan.scanning}
        title={t('form.scanBox')}
        onClose={() => scan.setScanning(false)}
        onDetected={(code) => void scan.scanned(code)}
      />
    </>
  );
}
