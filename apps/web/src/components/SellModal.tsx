// "Sell" (roadmap 2.7, decided 2026-11-25): one or more owned items sold together. Asks the
// buyer or marketplace, the date, a price per item, shipping the buyer paid, fees taken off
// (filled in from the marketplace's usual fee when it has one), postage you paid, and
// optionally what actually reached your account. Core records the sale and marks the items
// sold; the sale's page then shows cash in hand and gain or loss per item.

import { Alert, Button, Group, Modal, SimpleGrid, Stack, Text } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { todayLocal } from '../lib/dates.ts';
import { formatMoney } from '../lib/money.ts';
import type { OrderView } from '../lib/orders.ts';
import { useReferenceList } from '../lib/queries.ts';
import { uuidv7 } from '../lib/uuid.ts';
import { DayInput, InputGuard, type Money, MoneyInput, useInputGuard } from './inputs.tsx';
import { ReferenceSelect } from './ReferenceSelect.tsx';

export function SellModal({
  opened,
  collectionId,
  currency,
  items,
  onClose,
}: {
  opened: boolean;
  collectionId: string;
  /** The collection's base currency (sales are entered in it). */
  currency: string;
  items: {
    id: string;
    displayName: string | null;
    askingPriceMinor?: number | null;
    askingCurrency?: string | null;
  }[];
  onClose: () => void;
}) {
  const { t } = useTranslation(['items', 'common']);
  const guard = useInputGuard();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const retailers = useReferenceList(collectionId, 'retailer');
  const [retailerId, setRetailerId] = useState<string | null>(null);
  const [orderedOn, setOrderedOn] = useState(todayLocal());
  const [prices, setPrices] = useState<Record<string, number | null>>({});
  const [shipping, setShipping] = useState<number | null>(null);
  const [fees, setFees] = useState<number | null>(null);
  const [feesTouched, setFeesTouched] = useState(false);
  const [postage, setPostage] = useState<number | null>(null);
  const [net, setNet] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  /** One id per sale until it's recorded: a retry after a lost reply doesn't sell twice (W12). */
  const requestId = useRef(uuidv7());
  const [error, setError] = useState<string | null>(null);

  // Start each item at its asking price, when it has one.
  const itemKey = items.map((i) => i.id).join(',');
  // Loads riding on these items are marked sold with them unless they're on the sale too
  // (§13 2026-12-11): say so before saving.
  const riding = useQuery({
    queryKey: [collectionId, 'loads-going-along', itemKey],
    queryFn: () =>
      api<{ loads: { id: string; displayName: string | null; roadNumber: string | null }[] }>(
        inCollection(collectionId, '/items/loads-going-along'),
        { method: 'POST', body: { itemIds: items.map((i) => i.id) } },
      ),
    enabled: opened && items.length > 0,
  });
  const loads = riding.data?.loads ?? [];
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the chosen items change
  useEffect(() => {
    // A sale is entered in the collection's currency: an asking price in another one (¥5,000)
    // isn't a starting price here, so that item starts empty.
    setPrices(
      Object.fromEntries(
        items.map((i) => [
          i.id,
          !i.askingCurrency || i.askingCurrency === currency ? (i.askingPriceMinor ?? null) : null,
        ]),
      ),
    );
    // Other items are another sale: a new request id, never one already used (R1).
    requestId.current = uuidv7();
  }, [itemKey]);
  // Reopened, it's a new sale too (the dialog stays mounted while closed).
  useEffect(() => {
    if (opened) requestId.current = uuidv7();
  }, [opened]);

  const itemsTotal = items.reduce((a, i) => a + (prices[i.id] ?? 0), 0);
  const feeBp = (retailers.data?.find((r) => r.id === retailerId)?.defaultFeeBp as number | null | undefined) ?? null;
  // Suggest fees from the marketplace's usual rate on what the buyer paid, until typed.
  const suggestedFees = feeBp != null ? Math.round(((itemsTotal + (shipping ?? 0)) * feeBp) / 10000) : null;
  const shownFees = feesTouched ? fees : (suggestedFees ?? fees);
  const cashInHand = net ?? itemsTotal + (shipping ?? 0) - (shownFees ?? 0) - (postage ?? 0);
  const m = (minor: number | null): Money | null => (minor == null ? null : { amountMinor: minor, currency });

  const save = async () => {
    if (guard.blocked()) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderedOn)) {
      setError(t('sell.dateFormat'));
      return;
    }
    if (items.some((i) => prices[i.id] == null)) {
      setError(t('sell.needPrices'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const sale = await api<OrderView>(inCollection(collectionId, '/orders/sales'), {
        method: 'POST',
        requestId: requestId.current,
        body: {
          retailerId,
          orderedOn,
          lines: items.map((i) => ({ itemId: i.id, priceMinor: prices[i.id] ?? 0 })),
          shippingMinor: shipping ?? 0,
          feesMinor: shownFees ?? 0,
          shippingCostMinor: postage ?? 0,
          netReceivedMinor: net,
          // The loads named in the note: refused if others ride on these items by now.
          loadIds: loads.map((l) => l.id),
        },
      });
      requestId.current = uuidv7(); // the next sale is a new one
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      onClose();
      navigate(`/c/${collectionId}/orders/${sale.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('sell.saveFailed'));
      // The first Save went through (its reply was lost) and something changed since: that id
      // is used up. Show what's true now and open the sale that was recorded (R1, as the order
      // form does).
      if (err instanceof ApiError && err.details.alreadySaved === true) {
        requestId.current = uuidv7();
        await queryClient.invalidateQueries({ queryKey: [collectionId] });
        const first = err.details.firstId;
        if (typeof first === 'string') {
          onClose();
          navigate(`/c/${collectionId}/orders/${first}`);
        }
        return;
      }
      // The loads changed: show the ones riding now before the seller saves again.
      if (err instanceof ApiError && err.status === 409) void riding.refetch();
    } finally {
      setBusy(false);
    }
  };

  return (
    <InputGuard value={guard}>
      <Modal
        opened={opened}
        onClose={onClose}
        title={items.length === 1 ? t('sell.titleOne') : t('sell.titleMany', { count: items.length })}
        size="lg"
      >
        <Stack>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <ReferenceSelect
              collectionId={collectionId}
              kind="retailer"
              label={t('sell.soldTo')}
              placeholder={t('sell.soldToPlaceholder')}
              value={retailerId}
              onChange={setRetailerId}
            />
            <DayInput label={t('sell.date')} value={orderedOn} onChange={setOrderedOn} />
          </SimpleGrid>
          <Stack gap={6}>
            {items.map((i) => (
              <Group key={i.id} justify="space-between" wrap="nowrap">
                <Text size="sm" style={{ flex: 1, minWidth: 0 }} truncate>
                  {i.displayName ?? t('sell.unnamed')}
                </Text>
                <MoneyInput
                  aria-label={t('sell.salePrice')}
                  placeholder={t('sell.price')}
                  currency={currency}
                  w={130}
                  value={m(prices[i.id] ?? null)}
                  onChange={(v) => setPrices((p) => ({ ...p, [i.id]: v?.amountMinor ?? null }))}
                />
              </Group>
            ))}
          </Stack>
          {riding.isError && (
            <Group gap="xs">
              <Text c="red" size="sm">
                {t('sell.loadsCheckFailed')}
              </Text>
              <Button size="xs" variant="default" onClick={() => riding.refetch()}>
                {t('sell.tryAgain')}
              </Button>
            </Group>
          )}
          {loads.length > 0 && (
            <Alert variant="light" color="yellow" p="xs">
              <Text size="sm">
                {t('sell.loadsToo', {
                  count: loads.length,
                  names: loads
                    .map((l) => [l.displayName ?? t('sell.unnamed'), l.roadNumber].filter(Boolean).join(' '))
                    .join(', '),
                })}
              </Text>
            </Alert>
          )}
          <SimpleGrid cols={{ base: 2, sm: 4 }}>
            <MoneyInput
              label={t('sell.shipping')}
              currency={currency}
              value={m(shipping)}
              onChange={(v) => setShipping(v?.amountMinor ?? null)}
            />
            <MoneyInput
              label={t('sell.fees')}
              description={!feesTouched && feeBp != null ? t('sell.usualFee', { percent: feeBp / 100 }) : undefined}
              currency={currency}
              value={m(shownFees)}
              onChange={(v) => {
                setFeesTouched(true);
                setFees(v?.amountMinor ?? null);
              }}
            />
            <MoneyInput
              label={t('sell.postage')}
              currency={currency}
              value={m(postage)}
              onChange={(v) => setPostage(v?.amountMinor ?? null)}
            />
            <MoneyInput
              label={t('sell.received')}
              description={t('sell.ifKnown')}
              currency={currency}
              value={m(net)}
              onChange={(v) => setNet(v?.amountMinor ?? null)}
            />
          </SimpleGrid>
          <Text size="sm">
            <Trans
              t={t}
              i18nKey="sell.cash"
              values={{ amount: formatMoney(cashInHand, currency) }}
              components={{ b: <b /> }}
            />
            <Text span c="dimmed" size="xs">
              {t('sell.gainNote')}
            </Text>
          </Text>
          {error && (
            <Text c="red" size="sm">
              {error}
            </Text>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              {t('common:cancel')}
            </Button>
            {/* Not before the note's loads are known: the sale sends them to be checked. */}
            <Button loading={busy} disabled={!riding.isSuccess} onClick={save}>
              {t('sell.record')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </InputGuard>
  );
}
