// "Mark arrived" (roadmap 2.4, decided 2026-11-25): several preordered items at once. One
// dialog asks the arrival date, where they're stored, and whether to record the remaining
// balance as paid on orders that are now complete. Core does the rest (items owned, orders
// complete or partly received).

import { Alert, Button, Checkbox, Group, List, Modal, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { todayLocal } from '../lib/dates.ts';
import { formatMoney } from '../lib/money.ts';
import type { ItemSummary } from '../lib/queries.ts';
import { ReferenceSelect } from './ReferenceSelect.tsx';

interface ReceiveResult {
  itemIds: string[];
  orders: { orderId: string; status: string; balancePaidMinor: number }[];
}

export function ReceiveModal({
  opened,
  collectionId,
  items,
  onClose,
  onDone,
}: {
  opened: boolean;
  collectionId: string;
  items: Pick<ItemSummary, 'id' | 'displayName' | 'purchase'>[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation(['items', 'common']);
  const queryClient = useQueryClient();
  const [receivedOn, setReceivedOn] = useState(todayLocal());
  const [locationId, setLocationId] = useState<string | null>(null);
  const [payBalance, setPayBalance] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Orders with money still owed among the chosen items (the balance is per order).
  const owing = new Map<string, { name: string; minor: number; currency: string }>();
  for (const i of items) {
    const p = i.purchase;
    if (p && p.orderBalanceDueMinor > 0) {
      owing.set(p.orderId, {
        name:
          [p.retailerName, p.orderNumber && t('receive.orderNumber', { number: p.orderNumber })]
            .filter(Boolean)
            .join(' ') || t('receive.anOrder'),
        minor: p.orderBalanceDueMinor,
        currency: p.currency,
      });
    }
  }

  const save = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedOn)) {
      setError(t('receive.dateFormat'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api<ReceiveResult>(inCollection(collectionId, '/items/receive'), {
        method: 'POST',
        body: { itemIds: items.map((i) => i.id), receivedOn, locationId, payBalance: owing.size > 0 && payBalance },
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      const completed = res.orders.filter((o) => o.status === 'complete').length;
      const partly = res.orders.filter((o) => o.status === 'partially_received').length;
      notifications.show({
        message: [
          t('receive.nowOwned', { count: res.itemIds.length }),
          completed > 0 && t('receive.complete', { count: completed }),
          partly > 0 && t('receive.partly', { count: partly }),
        ]
          .filter(Boolean)
          .join(' · '),
      });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('receive.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title={t('receive.title', { count: items.length })}>
      <Stack>
        <List size="sm" spacing={2}>
          {items.slice(0, 8).map((i) => (
            <List.Item key={i.id}>{i.displayName ?? t('receive.unnamed')}</List.Item>
          ))}
          {items.length > 8 && <List.Item>{t('receive.more', { count: items.length - 8 })}</List.Item>}
        </List>
        <TextInput
          label={t('receive.arrivedOn')}
          placeholder={t('receive.datePlaceholder')}
          value={receivedOn}
          onChange={(e) => setReceivedOn(e.currentTarget.value)}
        />
        <ReferenceSelect
          collectionId={collectionId}
          kind="location"
          label={t('receive.storedAt')}
          placeholder={t('receive.leave')}
          clearable
          value={locationId}
          onChange={setLocationId}
        />
        {owing.size > 0 && (
          <Alert variant="light" color="blue">
            <Checkbox
              label={t('receive.payBalance')}
              checked={payBalance}
              onChange={(e) => setPayBalance(e.currentTarget.checked)}
            />
            <Text size="xs" c="dimmed" mt={6}>
              {t('receive.owed', {
                list: [...owing.values()].map((o) => `${o.name} ${formatMoney(o.minor, o.currency)}`).join(', '),
              })}
            </Text>
          </Alert>
        )}
        {error && (
          <Text c="red" size="sm">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('common:cancel')}
          </Button>
          <Button loading={busy} onClick={save}>
            {t('receive.button')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
