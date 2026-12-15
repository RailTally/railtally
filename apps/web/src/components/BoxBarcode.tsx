// Barcodes on an item's page (roadmap 3.5, decided 2026-11-27): the product's saved barcodes,
// "Scan a box" to record one, and a box barcode waiting to be confirmed (from a show, or
// just scanned). Cases get swapped, so a scanned code only goes on the product when the
// user says "This barcode is right" after checking the item.

import { Alert, Badge, Button, Group, Paper, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconBarcode } from '@tabler/icons-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { BarcodeScanner } from './BarcodeScanner.tsx';

// mfr_sku: a maker's own number printed as a barcode (a 10-digit Micro-Trains code, say).
const BARCODE_KINDS = new Set(['upc', 'ean', 'jan', 'mfr_sku']);

export function BoxBarcode({
  collectionId,
  itemId,
  version,
  boxBarcode,
  hasProduct,
  productBarcodes,
  canEdit,
  onChanged,
}: {
  collectionId: string;
  itemId: string;
  version: number;
  boxBarcode: string | null;
  hasProduct: boolean;
  productBarcodes: { kind: string; value: string }[];
  canEdit: boolean;
  onChanged: () => Promise<unknown> | unknown;
}) {
  const { t } = useTranslation('items');
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const codes = productBarcodes.filter((b) => BARCODE_KINDS.has(b.kind));

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      await onChanged();
      if (ok) notifications.show({ color: 'rtgreen', message: ok });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('barcode.saveFailed') });
    } finally {
      setBusy(false);
    }
  };
  const setBox = (code: string | null) =>
    api(inCollection(collectionId, `/items/${itemId}`), { method: 'PATCH', body: { version, boxBarcode: code } });

  if (!boxBarcode && codes.length === 0 && !canEdit) return null;
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="xs">
        <Group justify="space-between">
          <Text fw={600}>{t('barcode.title')}</Text>
          {canEdit && (
            <Button size="xs" variant="light" leftSection={<IconBarcode size={14} />} onClick={() => setScanning(true)}>
              {t('barcode.scan')}
            </Button>
          )}
        </Group>
        {codes.length > 0 ? (
          <Group gap={6}>
            {codes.map((b) => (
              <Badge key={`${b.kind}-${b.value}`} variant="light" color="gray" tt="none">
                {b.kind === 'mfr_sku' ? t('barcode.makerCode') : b.kind.toUpperCase()} {b.value}
              </Badge>
            ))}
          </Group>
        ) : (
          <Text size="sm" c="dimmed">
            {t('barcode.none')}
          </Text>
        )}
        {boxBarcode && (
          <Alert color="brass" variant="light" icon={<IconBarcode size={18} />}>
            <Text size="sm">
              <Trans t={t} i18nKey="barcode.unchecked" values={{ code: boxBarcode }} components={{ b: <b /> }} />
              {!hasProduct && t('barcode.pickProduct')}
            </Text>
            {canEdit && (
              <Group gap="xs" mt="xs">
                <Button
                  size="xs"
                  loading={busy}
                  disabled={!hasProduct}
                  onClick={() =>
                    run(
                      () => api(inCollection(collectionId, `/items/${itemId}/confirm-box-barcode`), { method: 'POST' }),
                      t('barcode.saved'),
                    )
                  }
                >
                  {t('barcode.right')}
                </Button>
                <Button size="xs" variant="default" disabled={busy} onClick={() => run(() => setBox(null))}>
                  {t('barcode.notThis')}
                </Button>
              </Group>
            )}
          </Alert>
        )}
      </Stack>
      <BarcodeScanner
        opened={scanning}
        title={t('barcode.scanTitle')}
        onClose={() => setScanning(false)}
        onDetected={(code) => {
          setScanning(false);
          run(() => setBox(code));
        }}
      />
    </Paper>
  );
}
