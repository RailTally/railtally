// "It was preordered first" on a bought item's cost card (2026-12-17): gives the item the
// preorder order it was taken on, without deleting and re-adding it. Core addPreorderHistory
// links the item's line to that order and records the deposit on the order that billed it.

import { Button, Checkbox, Group, Modal, SegmentedControl, Select, Stack, Text, TextInput } from '@mantine/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, inCollection } from '../lib/api.ts';
import type { ItemPurchase } from '../lib/items.ts';
import { orderDate, useOrderSummaries } from '../lib/orders.ts';
import { DayInput, InputGuard, type Money, MoneyInput, useInputGuard } from './inputs.tsx';

export function PreorderHistoryModal({
  collectionId,
  itemId,
  purchase,
  onClose,
  onDone,
}: {
  collectionId: string;
  itemId: string;
  purchase: ItemPurchase;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const { t } = useTranslation('items');
  const guard = useInputGuard();
  const orders = useOrderSummaries(collectionId);
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [orderNumber, setOrderNumber] = useState('');
  const [orderedOn, setOrderedOn] = useState('');
  const [orderId, setOrderId] = useState<string | null>(null);
  const [deposit, setDeposit] = useState<Money | null>(null);
  const [addToPrice, setAddToPrice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Orders it could have been preordered on: other purchases in the same money, still live.
  const choices = (orders.data ?? [])
    .filter(
      (o) =>
        o.direction === 'purchase' &&
        o.id !== purchase.orderId &&
        o.currency === purchase.currency &&
        o.status !== 'cancelled' &&
        o.status !== 'draft' &&
        o.deletedAt === null,
    )
    .map((o) => ({
      value: o.id,
      label: [
        o.retailerName,
        orderDate(o.orderedOn),
        o.orderNumber && t('detail.orderNumber', { number: o.orderNumber }),
      ]
        .filter(Boolean)
        .join(' · '),
    }));

  // A deposit of 0 is no deposit (Antigravity review of fa69cf9).
  const paid = deposit && deposit.amountMinor > 0 ? deposit : null;
  // The price can take a deposit typed here, or one the picked order holds on its own.
  const canAddToPrice = paid !== null || mode === 'existing';
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(orderedOn);
  const ready = mode === 'new' ? dateOk : orderId !== null;

  const save = async () => {
    if (guard.blocked() || !ready) return;
    setBusy(true);
    setError(null);
    try {
      await api(inCollection(collectionId, `/items/${itemId}/preorder-history`), {
        method: 'POST',
        body: {
          preorder:
            mode === 'new'
              ? { kind: 'new', orderedOn, orderNumber: orderNumber.trim() || null }
              : { kind: 'existing', orderId },
          ...(paid ? { deposit: { amountMinor: paid.amountMinor } } : {}),
          ...(canAddToPrice && addToPrice ? { addDepositToPrice: true } : {}),
        },
      });
      await onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('preorderHistory.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <InputGuard value={guard}>
      <Modal opened onClose={onClose} title={t('preorderHistory.title')}>
        <Stack>
          <Text size="sm" c="dimmed">
            {t('preorderHistory.intro')}
          </Text>
          <SegmentedControl
            value={mode}
            onChange={(v) => setMode(v === 'existing' ? 'existing' : 'new')}
            data={[
              { value: 'new', label: t('preorderHistory.newOrder') },
              { value: 'existing', label: t('preorderHistory.existingOrder') },
            ]}
          />
          {mode === 'new' ? (
            <>
              <TextInput
                label={t('preorderHistory.orderNumber')}
                value={orderNumber}
                onChange={(e) => setOrderNumber(e.currentTarget.value)}
                maxLength={80}
              />
              <DayInput label={t('preorderHistory.orderedOn')} required value={orderedOn} onChange={setOrderedOn} />
            </>
          ) : (
            <Select
              label={t('preorderHistory.pickOrder')}
              placeholder={t('preorderHistory.pickOrderHint')}
              data={choices}
              value={orderId}
              onChange={setOrderId}
              searchable
              nothingFoundMessage={t('preorderHistory.noOrders')}
            />
          )}
          <MoneyInput
            label={t('preorderHistory.deposit')}
            description={t('preorderHistory.depositHint')}
            currency={purchase.currency}
            value={deposit}
            onChange={setDeposit}
          />
          {canAddToPrice && (
            <Checkbox
              checked={addToPrice}
              onChange={(e) => setAddToPrice(e.currentTarget.checked)}
              label={t('preorderHistory.addToPrice')}
              description={t('preorderHistory.addToPriceHint')}
            />
          )}
          {error && (
            <Text c="red" size="sm">
              {error}
            </Text>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('preorderHistory.cancel')}
            </Button>
            <Button loading={busy} disabled={!ready} onClick={save}>
              {t('preorderHistory.save')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </InputGuard>
  );
}
