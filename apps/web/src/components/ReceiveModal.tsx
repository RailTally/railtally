// "Mark arrived" (roadmap 2.4, decided 2026-11-25): several preordered items at once. One
// dialog asks the arrival date, where they're stored, and whether to record the remaining
// balance as paid on orders that are now complete. Core does the rest (items owned, orders
// complete or partly received).
//
// Billing (2026-12-04): when something is still owed, it also asks how the rest was billed:
// on the same order (a new price, shipping and tax charged now) or on a new order with its
// own number, shipping and tax, which links back to the preorder (core orders/billing.ts).

import { Alert, Button, Checkbox, Group, List, Modal, SegmentedControl, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { todayLocal } from '../lib/dates.ts';
import { formatMoney } from '../lib/money.ts';
import { type ItemSummary, useSettings } from '../lib/queries.ts';
import { DayInput, InputGuard, type Money, MoneyInput, useInputGuard } from './inputs.tsx';
import { ReferenceSelect } from './ReferenceSelect.tsx';

interface ReceiveResult {
  itemIds: string[];
  orders: { orderId: string; status: string; balancePaidMinor: number }[];
}

type Billing = 'same' | 'new';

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
  const guard = useInputGuard();
  const queryClient = useQueryClient();
  const settings = useSettings(collectionId);
  const [receivedOn, setReceivedOn] = useState(todayLocal());
  const [locationId, setLocationId] = useState<string | null>(null);
  const [payBalance, setPayBalance] = useState(true);
  const [billing, setBilling] = useState<Billing>('same');
  const [orderNumber, setOrderNumber] = useState('');
  const [billedOn, setBilledOn] = useState<string | null>(null);
  const [prices, setPrices] = useState<Record<string, Money | null>>({});
  const [shipping, setShipping] = useState<Money | null>(null);
  const [tax, setTax] = useState<Money | null>(null);
  const [total, setTotal] = useState<Money | null>(null);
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
  const sourceOrders = new Set(items.flatMap((i) => (i.purchase ? [i.purchase.orderId] : [])));
  // "Same order" can take new prices and charges only when the items are on one order.
  const oneOrder = sourceOrders.size === 1;
  const currency = items.find((i) => i.purchase)?.purchase?.currency ?? settings.data?.collection.baseCurrency ?? 'USD';
  const priced = billing === 'new' ? items : items.filter((i) => i.purchase);

  const billingBody = () => {
    const byItem: Record<string, number> = {};
    for (const [itemId, m] of Object.entries(prices)) if (m) byItem[itemId] = m.amountMinor;
    const extras = {
      ...(shipping ? { shippingMinor: shipping.amountMinor } : {}),
      ...(tax ? { taxMinor: tax.amountMinor } : {}),
    };
    if (billing === 'new') {
      return {
        target: {
          kind: 'new',
          orderNumber: orderNumber.trim() || null,
          orderedOn: billedOn ?? receivedOn,
          ...extras,
          ...(total ? { totalMinor: total.amountMinor } : {}),
        },
        prices: byItem,
      };
    }
    const changed = Object.keys(byItem).length > 0 || Object.keys(extras).length > 0;
    return oneOrder && changed ? { target: { kind: 'same', ...extras }, prices: byItem } : undefined;
  };

  const save = async () => {
    if (guard.blocked()) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedOn)) {
      setError(t('receive.dateFormat'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const asked = owing.size > 0;
      const res = await api<ReceiveResult>(inCollection(collectionId, '/items/receive'), {
        method: 'POST',
        body: {
          itemIds: items.map((i) => i.id),
          receivedOn,
          locationId,
          payBalance: asked && payBalance,
          ...(asked ? { billing: billingBody() } : {}),
        },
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
    <InputGuard value={guard}>
      <Modal opened={opened} onClose={onClose} title={t('receive.title', { count: items.length })} size="lg">
        <Stack>
          <List size="sm" spacing={2}>
            {items.slice(0, 8).map((i) => (
              <List.Item key={i.id}>{i.displayName ?? t('receive.unnamed')}</List.Item>
            ))}
            {items.length > 8 && <List.Item>{t('receive.more', { count: items.length - 8 })}</List.Item>}
          </List>
          <DayInput label={t('receive.arrivedOn')} value={receivedOn} onChange={setReceivedOn} />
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
              <Stack gap="sm">
                <Text size="sm">
                  {t('receive.owed', {
                    list: [...owing.values()].map((o) => `${o.name} ${formatMoney(o.minor, o.currency)}`).join(', '),
                  })}
                </Text>
                <div>
                  <Text size="sm" fw={500} mb={4}>
                    {t('receive.billedHow')}
                  </Text>
                  <SegmentedControl
                    aria-label={t('receive.billedHow')}
                    value={billing}
                    onChange={(v) => setBilling(v as Billing)}
                    data={[
                      { value: 'same', label: t('receive.billedSame') },
                      { value: 'new', label: t('receive.billedNew') },
                    ]}
                  />
                  <Text size="xs" c="dimmed" mt={4}>
                    {billing === 'new'
                      ? t('receive.billedNewHint')
                      : oneOrder
                        ? t('receive.billedSameHint')
                        : t('receive.billedSameSeveral')}
                  </Text>
                </div>
                {billing === 'new' && (
                  <Group grow align="flex-start">
                    <TextInput
                      label={t('receive.newOrderNumber')}
                      value={orderNumber}
                      onChange={(e) => setOrderNumber(e.currentTarget.value)}
                    />
                    <DayInput label={t('receive.billedOn')} value={billedOn ?? receivedOn} onChange={setBilledOn} />
                  </Group>
                )}
                {(billing === 'new' || oneOrder) && (
                  <>
                    {priced.map((i) => (
                      <MoneyInput
                        key={i.id}
                        label={t('receive.priceFor', { name: i.displayName ?? t('receive.unnamed') })}
                        placeholder={i.purchase ? t('receive.keepPrice') : t('receive.needPrice')}
                        currency={currency}
                        value={prices[i.id] ?? null}
                        onChange={(m) => setPrices((p) => ({ ...p, [i.id]: m }))}
                      />
                    ))}
                    <Group grow align="flex-start">
                      <MoneyInput
                        label={billing === 'new' ? t('receive.shipping') : t('receive.shippingNow')}
                        currency={currency}
                        value={shipping}
                        onChange={setShipping}
                      />
                      <MoneyInput
                        label={billing === 'new' ? t('receive.tax') : t('receive.taxNow')}
                        currency={currency}
                        value={tax}
                        onChange={setTax}
                      />
                      {billing === 'new' && (
                        <MoneyInput
                          label={t('receive.totalCharged')}
                          placeholder={t('receive.totalWorkedOut')}
                          currency={currency}
                          value={total}
                          onChange={setTotal}
                        />
                      )}
                    </Group>
                  </>
                )}
                <Checkbox
                  label={billing === 'new' ? t('receive.payNew') : t('receive.payBalance')}
                  checked={payBalance}
                  onChange={(e) => setPayBalance(e.currentTarget.checked)}
                />
              </Stack>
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
    </InputGuard>
  );
}
