// "Sell" (roadmap 2.7, decided 2026-11-25): one or more owned items sold together. Asks the
// buyer or marketplace, the date, a price per item, shipping the buyer paid, fees taken off
// (filled in from the marketplace's usual fee when it has one), postage you paid, and
// optionally what actually reached your account. Core records the sale and marks the items
// sold; the sale's page then shows cash in hand and gain or loss per item.

import { Button, Group, Modal, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { todayLocal } from '../lib/dates.ts';
import { formatMoney } from '../lib/money.ts';
import type { OrderView } from '../lib/orders.ts';
import { useReferenceList } from '../lib/queries.ts';
import { type Money, MoneyInput } from './inputs.tsx';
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
  items: { id: string; displayName: string | null; askingPriceMinor?: number | null }[];
  onClose: () => void;
}) {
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
  const [error, setError] = useState<string | null>(null);

  // Start each item at its asking price, when it has one.
  const itemKey = items.map((i) => i.id).join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the chosen items change
  useEffect(() => {
    setPrices(Object.fromEntries(items.map((i) => [i.id, i.askingPriceMinor ?? null])));
  }, [itemKey]);

  const itemsTotal = items.reduce((a, i) => a + (prices[i.id] ?? 0), 0);
  const feeBp = (retailers.data?.find((r) => r.id === retailerId)?.defaultFeeBp as number | null | undefined) ?? null;
  // Suggest fees from the marketplace's usual rate on what the buyer paid, until typed.
  const suggestedFees = feeBp != null ? Math.round(((itemsTotal + (shipping ?? 0)) * feeBp) / 10000) : null;
  const shownFees = feesTouched ? fees : (suggestedFees ?? fees);
  const cashInHand = net ?? itemsTotal + (shipping ?? 0) - (shownFees ?? 0) - (postage ?? 0);
  const m = (minor: number | null): Money | null => (minor == null ? null : { amountMinor: minor, currency });

  const save = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderedOn)) {
      setError('Date as 2026-11-25');
      return;
    }
    if (items.some((i) => prices[i.id] == null)) {
      setError('Enter a price for each item (0 if it went in free)');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const sale = await api<OrderView>(inCollection(collectionId, '/orders/sales'), {
        method: 'POST',
        body: {
          retailerId,
          orderedOn,
          lines: items.map((i) => ({ itemId: i.id, priceMinor: prices[i.id] ?? 0 })),
          shippingMinor: shipping ?? 0,
          feesMinor: shownFees ?? 0,
          shippingCostMinor: postage ?? 0,
          netReceivedMinor: net,
        },
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      onClose();
      navigate(`/c/${collectionId}/orders/${sale.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save. Check your connection.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={`Sell ${items.length === 1 ? 'this item' : `${items.length} items`}`}
      size="lg"
    >
      <Stack>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <ReferenceSelect
            collectionId={collectionId}
            kind="retailer"
            label="Sold to / through"
            placeholder="eBay, a show, a club member…"
            value={retailerId}
            onChange={setRetailerId}
          />
          <TextInput
            label="Date"
            placeholder="2026-11-25"
            value={orderedOn}
            onChange={(e) => setOrderedOn(e.currentTarget.value)}
          />
        </SimpleGrid>
        <Stack gap={6}>
          {items.map((i) => (
            <Group key={i.id} justify="space-between" wrap="nowrap">
              <Text size="sm" style={{ flex: 1, minWidth: 0 }} truncate>
                {i.displayName ?? 'Unnamed item'}
              </Text>
              <MoneyInput
                aria-label="Sale price"
                placeholder="Price"
                currency={currency}
                w={130}
                value={m(prices[i.id] ?? null)}
                onChange={(v) => setPrices((p) => ({ ...p, [i.id]: v?.amountMinor ?? null }))}
              />
            </Group>
          ))}
        </Stack>
        <SimpleGrid cols={{ base: 2, sm: 4 }}>
          <MoneyInput
            label="Shipping charged"
            currency={currency}
            value={m(shipping)}
            onChange={(v) => setShipping(v?.amountMinor ?? null)}
          />
          <MoneyInput
            label="Fees"
            description={!feesTouched && feeBp != null ? `${feeBp / 100}% usual` : undefined}
            currency={currency}
            value={m(shownFees)}
            onChange={(v) => {
              setFeesTouched(true);
              setFees(v?.amountMinor ?? null);
            }}
          />
          <MoneyInput
            label="Postage you paid"
            currency={currency}
            value={m(postage)}
            onChange={(v) => setPostage(v?.amountMinor ?? null)}
          />
          <MoneyInput
            label="Actually received"
            description="If you know it"
            currency={currency}
            value={m(net)}
            onChange={(v) => setNet(v?.amountMinor ?? null)}
          />
        </SimpleGrid>
        <Text size="sm">
          Cash in hand: <b>{formatMoney(cashInHand, currency)}</b>
          <Text span c="dimmed" size="xs">
            {' '}
            (gain or loss per item is shown on the sale once it's saved)
          </Text>
        </Text>
        {error && (
          <Text c="red" size="sm">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={save}>
            Record sale
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
