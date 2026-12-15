// Print (PL1, design "For-sale list and printed lists", approved 2026-12-14): the items list as
// it is on screen (tab, category, filters, search) as a PDF made on the server, so it looks the
// same from the desktop app, a browser or a phone. Pocket list for shows, or a full table with
// the screen's columns. Prices are off unless ticked, every time, so a list left on a show
// table never says what you paid.

import { Alert, Button, Group, Modal, SegmentedControl, Select, Stack, Switch, Text, TextInput } from '@mantine/core';
import { IconDownload } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { inCollection, LONG_TIMEOUT_MS, timeoutSignal } from '../lib/api.ts';

const KEY = 'railtally.printList';

type Layout = 'pocket' | 'table';
type Order = 'road' | 'maker' | 'screen';
interface Remembered {
  layout: Layout;
  order: Order;
  photos: boolean;
  paper: 'letter' | 'a4' | null;
}

function remembered(): Remembered {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return {
      layout: s.layout === 'table' ? 'table' : 'pocket',
      order: s.order === 'maker' || s.order === 'screen' ? s.order : 'road',
      photos: s.photos === true,
      paper: s.paper === 'a4' || s.paper === 'letter' ? s.paper : null,
    };
  } catch {
    return { layout: 'pocket', order: 'road', photos: false, paper: null };
  }
}

export interface PrintListRequest {
  statuses: string[];
  forSale?: boolean;
  category?: string;
  locationId?: string;
  tagId?: string;
  seriesId?: string;
  ownerMemberId?: string;
  q?: string;
  /** The screen's rows, in its current sort. */
  ids: string[];
  /** The screen's columns, in its order. */
  columns: string[];
}

export function PrintListModal({
  opened,
  collectionId,
  defaultTitle,
  units,
  request,
  onClose,
}: {
  opened: boolean;
  collectionId: string;
  /** Made from the tab and filters ("Owned: Rolling stock"); editable. */
  defaultTitle: string;
  /** Paper follows the collection's units until picked here. */
  units: 'imperial' | 'metric' | undefined;
  request: () => PrintListRequest;
  onClose: () => void;
}) {
  const { t } = useTranslation(['items', 'common']);
  const [saved, setSaved] = useState(remembered);
  const [prices, setPrices] = useState(false);
  const [title, setTitle] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const paper = saved.paper ?? (units === 'metric' ? 'a4' : 'letter');
  const update = (patch: Partial<Remembered>) =>
    setSaved((s) => {
      const next = { ...s, ...patch };
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    });

  const close = () => {
    setPrices(false);
    setTitle(null);
    setFailed(false);
    onClose();
  };

  const download = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const r = request();
      const body = {
        ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined && v !== '')),
        ids: saved.order === 'screen' ? r.ids : undefined,
        columns: r.columns,
        layout: saved.layout,
        order: saved.order,
        prices,
        photos: saved.layout === 'table' && saved.photos,
        paper,
        title: (title ?? defaultTitle).trim() || undefined,
      };
      const res = await fetch(inCollection(collectionId, '/export/print-list.pdf'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: timeoutSignal(LONG_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'railtally-list.pdf';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      close();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={close} title={t('print.title')}>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {t('print.intro')}
        </Text>
        <div>
          <Text size="sm" fw={500} mb={4}>
            {t('print.layout')}
          </Text>
          <SegmentedControl
            aria-label={t('print.layout')}
            fullWidth
            value={saved.layout}
            onChange={(v) => update({ layout: v === 'table' ? 'table' : 'pocket' })}
            data={[
              { value: 'pocket', label: t('print.pocket') },
              { value: 'table', label: t('print.table') },
            ]}
          />
          <Text size="xs" c="dimmed" mt={4}>
            {saved.layout === 'pocket' ? t('print.pocketHint') : t('print.tableHint')}
          </Text>
        </div>
        <Select
          label={t('print.order')}
          value={saved.order}
          onChange={(v) => update({ order: v === 'maker' || v === 'screen' ? v : 'road' })}
          allowDeselect={false}
          data={[
            { value: 'road', label: t('print.orderRoad') },
            { value: 'maker', label: t('print.orderMaker') },
            { value: 'screen', label: t('print.orderScreen') },
          ]}
        />
        <TextInput
          label={t('print.heading')}
          maxLength={120}
          value={title ?? defaultTitle}
          onChange={(e) => setTitle(e.currentTarget.value)}
        />
        <Switch
          label={t('print.prices')}
          description={t('print.pricesHint')}
          checked={prices}
          onChange={(e) => setPrices(e.currentTarget.checked)}
        />
        {saved.layout === 'table' && (
          <Switch
            label={t('print.photos')}
            checked={saved.photos}
            onChange={(e) => update({ photos: e.currentTarget.checked })}
          />
        )}
        <div>
          <Text size="sm" fw={500} mb={4}>
            {t('saleSheet.paper')}
          </Text>
          <SegmentedControl
            aria-label={t('saleSheet.paper')}
            value={paper}
            onChange={(v) => update({ paper: v === 'a4' ? 'a4' : 'letter' })}
            data={[
              { value: 'letter', label: t('saleSheet.letter') },
              { value: 'a4', label: t('saleSheet.a4') },
            ]}
          />
        </div>
        {failed && (
          <Alert color="red" variant="light">
            {t('print.failed')}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="subtle" color="gray" onClick={close}>
            {t('common:close')}
          </Button>
          <Button onClick={download} loading={busy} leftSection={<IconDownload size={16} />}>
            {t('print.download')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
