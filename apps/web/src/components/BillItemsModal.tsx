// "Add preordered items" on an order page (2026-12-04): items preordered on another order and
// billed on this one. Their lines move here with their deposits and link back to the preorder
// (core orders/billing.ts). Candidates: preordered items on other orders in the same currency,
// plus owned items that still owe something there (marked arrived before they were billed).

import { Alert, Button, Checkbox, Group, Modal, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { formatMoney } from '../lib/money.ts';
import type { OrderView } from '../lib/orders.ts';
import type { ItemSummary } from '../lib/queries.ts';
import { InputGuard, type Money, MoneyInput, useInputGuard } from './inputs.tsx';

export function BillItemsModal({
  collectionId,
  order,
  items,
  retailerName,
  onClose,
  onDone,
}: {
  collectionId: string;
  order: OrderView;
  items: ItemSummary[];
  retailerName: string | undefined;
  onClose: () => void;
  onDone: (next: OrderView) => Promise<unknown>;
}) {
  const { t } = useTranslation('orders');
  const guard = useInputGuard();
  const [chosen, setChosen] = useState<Record<string, Money | null | undefined>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const candidates = items
    .filter((i) => {
      const p = i.purchase;
      if (!p || p.orderId === order.id || p.currency !== order.currency) return false;
      return i.status === 'preordered' || (i.status === 'owned' && p.itemBalanceDueMinor > 0);
    })
    // Items from the same shop first.
    .sort(
      (a, b) =>
        Number(b.purchase?.retailerName === retailerName) - Number(a.purchase?.retailerName === retailerName) ||
        (a.displayName ?? '').localeCompare(b.displayName ?? ''),
    );
  const picked = Object.keys(chosen);

  const save = async () => {
    if (guard.blocked()) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api<OrderView>(inCollection(collectionId, `/orders/${order.id}/bill`), {
        method: 'POST',
        body: {
          items: picked.map((itemId) => {
            const price = chosen[itemId];
            return price ? { itemId, priceMinor: price.amountMinor } : { itemId };
          }),
        },
      });
      await onDone(next);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('bill.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <InputGuard value={guard}>
      <Modal opened onClose={onClose} title={t('bill.title')} size="lg">
        <Stack>
          <Text size="sm" c="dimmed">
            {t('bill.intro')}
          </Text>
          {candidates.length === 0 && (
            <Alert variant="light" color="gray">
              {t('bill.none', { currency: order.currency })}
            </Alert>
          )}
          {candidates.map((i) => {
            const p = i.purchase;
            const on = picked.includes(i.id);
            return (
              <Stack key={i.id} gap={4}>
                <Checkbox
                  checked={on}
                  onChange={(e) => {
                    const checked = e.currentTarget.checked;
                    setChosen((c) => {
                      const next = { ...c };
                      if (checked) next[i.id] = null;
                      else delete next[i.id];
                      return next;
                    });
                  }}
                  label={i.displayName ?? t('bill.unnamed')}
                  description={[
                    p?.retailerName,
                    p?.orderNumber && t('bill.orderNumber', { number: p.orderNumber }),
                    p && t('bill.stillOwed', { amount: formatMoney(p.itemBalanceDueMinor, p.currency) }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                />
                {on && (
                  <MoneyInput
                    ml={32}
                    maw={260}
                    size="xs"
                    label={t('bill.billedAt')}
                    placeholder={t('bill.keepPrice')}
                    currency={order.currency}
                    value={chosen[i.id] ?? null}
                    onChange={(m) => setChosen((c) => ({ ...c, [i.id]: m }))}
                  />
                )}
              </Stack>
            );
          })}
          {error && (
            <Text c="red" size="sm">
              {error}
            </Text>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('detail.cancel')}
            </Button>
            <Button loading={busy} disabled={picked.length === 0} onClick={save}>
              {t('bill.button', { count: picked.length })}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </InputGuard>
  );
}
