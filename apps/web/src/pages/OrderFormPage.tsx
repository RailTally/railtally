// New / edit order (roadmap 2.1). Lines are items (picked, or created inline in a short
// pop-up) and parts; shipping, tax, fees and discount are split across them by core. The
// total follows the lines until you type your own (the receipt's number wins). An order in
// another currency asks what it cost you in your own currency (decided 2026-11-25).
// Editing a sale (2.7) changes prices and fees only; its items stay as sold. Expense lines
// (2.8) appear when spend tracking is on in Settings.

import {
  ActionIcon,
  Alert,
  Anchor,
  Button,
  Group,
  Loader,
  Modal,
  NumberInput,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { type Money, MoneyInput } from '../components/inputs.tsx';
import { QuickItemModal } from '../components/QuickItemModal.tsx';
import { ReferenceSelect } from '../components/ReferenceSelect.tsx';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { todayLocal } from '../lib/dates.ts';
import { currencyOptions, formatMoney } from '../lib/money.ts';
import { ORDER_STATUS_LABELS, type OrderStatus, type OrderView, useOrder } from '../lib/orders.ts';
import { useItemSummaries, useReferenceList, useSettings } from '../lib/queries.ts';
import { SetForm } from './NewSetPage.tsx';
import { itemLabel } from './OrderDetailPage.tsx';

interface LineState {
  /** Stable key for React; also the server id for existing lines. */
  key: string;
  id?: string;
  kind: 'item' | 'parts' | 'expense';
  itemId: string | null;
  expenseCategoryId: string | null;
  description: string;
  quantity: number;
  /** Line total (price for the whole line), minor units. */
  totalMinor: number | null;
}

let keySeq = 0;
const newKey = () => `new-${++keySeq}`;

/** An empty line of the given kind. */
const blank = (kind: LineState['kind']): LineState => ({
  key: newKey(),
  kind,
  itemId: null,
  expenseCategoryId: null,
  description: '',
  quantity: 1,
  totalMinor: null,
});

const STATUSES: OrderStatus[] = ['complete', 'open', 'partially_received', 'cancelled'];

export function OrderFormPage() {
  const { collectionId = '', orderId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const settings = useSettings(collectionId);
  const existing = useOrder(collectionId, orderId);
  const items = useItemSummaries(collectionId, { statuses: [] });
  const editing = Boolean(orderId);
  const base = settings.data?.collection.baseCurrency ?? 'USD';

  const [loaded, setLoaded] = useState(false);
  const [retailerId, setRetailerId] = useState<string | null>(null);
  const [orderNumber, setOrderNumber] = useState('');
  const [orderedOn, setOrderedOn] = useState(todayLocal());
  const [status, setStatus] = useState<OrderStatus>('complete');
  const [currency, setCurrency] = useState<string | null>(null);
  // A new order takes the shop's usual currency (Plaza Japan → JPY) until you pick one yourself.
  const [currencyTouched, setCurrencyTouched] = useState(false);
  const retailers = useReferenceList(collectionId, 'retailer', { hidden: true, enabled: !orderId });
  const [lines, setLines] = useState<LineState[]>([]);
  const [shipping, setShipping] = useState<number | null>(null);
  const [tax, setTax] = useState<number | null>(null);
  const [fees, setFees] = useState<number | null>(null);
  const [discount, setDiscount] = useState<number | null>(null);
  const [allocation, setAllocation] = useState<'even' | 'by_price'>('by_price');
  const [postage, setPostage] = useState<number | null>(null);
  const [netReceived, setNetReceived] = useState<number | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [totalTouched, setTotalTouched] = useState(false);
  const [totalBase, setTotalBase] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [quickAddFor, setQuickAddFor] = useState<string | null>(null);
  const [setAddFor, setSetAddFor] = useState<string | null>(null);

  const cur = currency ?? base;
  const foreign = cur !== base;
  const isSale = existing.data?.direction === 'sale';
  const spendOn = settings.data?.settings['spend_tracking.enabled'] ?? false;

  // Fill the form once: from the order when editing, or with ?item= when starting from an item.
  useEffect(() => {
    if (loaded || !settings.data) return;
    if (editing) {
      const o = existing.data;
      if (!o) return;
      setRetailerId(o.retailerId);
      setOrderNumber(o.orderNumber ?? '');
      setOrderedOn(o.orderedOn);
      setStatus(o.status);
      setCurrency(o.currency);
      const spend = settings.data.settings['spend_tracking.enabled'];
      setLines(
        o.lines
          .filter((l) => spend || l.kind !== 'expense')
          .map((l) => ({
            key: l.id,
            id: l.id,
            kind: l.kind,
            itemId: l.itemId,
            expenseCategoryId: l.expenseCategoryId,
            description: l.description ?? '',
            quantity: l.quantity,
            totalMinor: l.lineTotalMinor,
          })),
      );
      setShipping(o.shippingMinor || null);
      setTax(o.taxMinor || null);
      setFees(o.feesMinor || null);
      setDiscount(o.discountMinor || null);
      setPostage(o.shippingCostMinor || null);
      setNetReceived(o.netReceivedMinor);
      setAllocation(o.allocationMethod);
      setTotal(o.totalMinor);
      // Keep following the lines if the saved total already matched them.
      setTotalTouched(o.warnings.some((w) => w.code === 'total_mismatch'));
      setTotalBase(o.currency !== o.baseCurrency ? o.totalBaseMinor : null);
      setNotes(o.notes ?? '');
    } else {
      setCurrency(base);
      const item = params.get('item');
      setLines([{ ...blank('item'), itemId: item }]);
    }
    setLoaded(true);
  }, [loaded, settings.data, editing, existing.data, params, base]);

  // "Put it on an order" from an item: once items load, start from its price and date bought.
  const fromItem = !editing ? params.get('item') : null;
  const fromItemRow = fromItem ? items.data?.find((i) => i.id === fromItem) : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once when the item row arrives
  useEffect(() => {
    if (!loaded || !fromItemRow) return;
    if (fromItemRow.acquiredOn) setOrderedOn(fromItemRow.acquiredOn);
    const minor =
      fromItemRow.pricePaidMinor != null && fromItemRow.pricePaidCurrency === (currency ?? base)
        ? fromItemRow.pricePaidMinor
        : null;
    if (minor != null)
      setLines((ls) =>
        ls.map((l) => (l.itemId === fromItemRow.id && l.totalMinor == null ? { ...l, totalMinor: minor } : l)),
      );
  }, [loaded, fromItemRow?.id]);

  const linesTotal = lines.reduce((a, l) => a + (l.totalMinor ?? 0), 0);
  // A buyer pays lines + shipping + tax − discount; on a purchase you also pay any fees.
  const calculated = linesTotal + (shipping ?? 0) + (tax ?? 0) + (isSale ? 0 : (fees ?? 0)) - (discount ?? 0);
  const shownTotal = totalTouched ? total : calculated;

  // An item's own price (typed or imported) starts its line, when the currencies match.
  const priceOf = (itemId: string | null): number | null => {
    const it = items.data?.find((i) => i.id === itemId);
    return it?.pricePaidMinor != null && it.pricePaidCurrency === cur ? it.pricePaidMinor : null;
  };
  const usedItems = new Set(lines.map((l) => l.itemId).filter(Boolean));
  const itemOptions = useMemo(
    () =>
      (items.data ?? [])
        .filter((i) => !i.partOfItemId)
        .map((i) => ({ value: i.id, label: itemLabel(i) }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [items.data],
  );

  if (editing && existing.isError) return <Text c="red">{existing.error.message}</Text>;
  if (!loaded) return <Loader />;

  const setLine = (key: string, patch: Partial<LineState>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const money = (m: Money | null) => m?.amountMinor ?? null;
  const asMoney = (minor: number | null): Money | null =>
    minor == null ? null : { amountMinor: minor, currency: cur };

  const save = async () => {
    const errs: Record<string, string> = {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderedOn)) errs.orderedOn = 'Date as 2026-11-25';
    lines.forEach((l) => {
      if (l.kind === 'item' && !l.itemId) errs[`line-${l.key}`] = 'Pick an item, or remove this line';
      if (l.kind === 'parts' && !l.description.trim()) errs[`line-${l.key}`] = 'Say what the parts were';
      if (l.kind === 'expense' && !l.description.trim() && !l.expenseCategoryId)
        errs[`line-${l.key}`] = 'Pick a category or say what it was';
    });
    if (shownTotal == null) errs.total = 'Enter the total';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    // With spend tracking off, expense lines aren't shown, so send them back unchanged.
    const keptExpenses = (existing.data?.lines ?? [])
      .filter((l) => !spendOn && l.kind === 'expense')
      .map((l) => ({
        id: l.id,
        kind: l.kind,
        expenseCategoryId: l.expenseCategoryId,
        description: l.description,
        quantity: l.quantity,
        unitPriceMinor: l.unitPriceMinor,
        lineTotalMinor: l.lineTotalMinor,
      }));
    const body = {
      retailerId,
      orderNumber: orderNumber.trim() || null,
      orderedOn,
      status,
      currency: cur,
      shippingMinor: shipping ?? 0,
      taxMinor: tax ?? 0,
      feesMinor: fees ?? 0,
      discountMinor: discount ?? 0,
      allocationMethod: allocation,
      subtotalMinor: linesTotal + keptExpenses.reduce((a, l) => a + l.lineTotalMinor, 0),
      totalMinor: shownTotal ?? 0,
      ...(foreign ? { totalBaseMinor: totalBase } : {}),
      ...(isSale ? { shippingCostMinor: postage ?? 0, netReceivedMinor: netReceived } : {}),
      notes: notes.trim() || null,
      lines: [
        ...lines.map((l) => ({
          ...(l.id ? { id: l.id } : {}),
          kind: l.kind,
          itemId: l.kind === 'item' ? l.itemId : null,
          expenseCategoryId: l.kind === 'expense' ? l.expenseCategoryId : null,
          description: l.kind === 'item' ? null : l.description.trim() || null,
          quantity: l.quantity,
          unitPriceMinor: Math.round((l.totalMinor ?? 0) / Math.max(1, l.quantity)),
          lineTotalMinor: l.totalMinor ?? 0,
        })),
        ...keptExpenses,
      ],
    };
    setBusy(true);
    try {
      const saved = editing
        ? await api<OrderView>(inCollection(collectionId, `/orders/${orderId}`), {
            method: 'PATCH',
            body: { ...body, version: existing.data?.version },
          })
        : await api<OrderView>(inCollection(collectionId, '/orders'), { method: 'POST', body });
      queryClient.setQueryData([collectionId, 'order', saved.id], saved);
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'orders'] });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'item'] });
      notifications.show({ message: isSale ? 'Sale saved' : editing ? 'Order saved' : 'Order added' });
      navigate(editing ? '..' : `../${saved.id}`, { relative: 'path' });
    } catch (err) {
      if (err instanceof ApiError) {
        const fieldErrs: Record<string, string> = {};
        for (const [k, v] of Object.entries(err.fields)) {
          const m = /^lines\.(\d+)\./.exec(k);
          const line = m ? lines[Number(m[1])] : undefined;
          fieldErrs[line ? `line-${line.key}` : k] = v[0] ?? 'invalid';
        }
        setErrors(fieldErrs);
        notifications.show({
          color: 'red',
          message:
            err.code === 'version_conflict' ? 'Someone else changed this order. Reload and try again.' : err.message,
        });
      } else {
        notifications.show({ color: 'red', message: 'Could not save. Check your connection.' });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack maw={900}>
      <Anchor component={Link} to=".." relative="path" size="sm">
        ← {isSale ? 'Back to the sale' : editing ? 'Back to the order' : 'Orders'}
      </Anchor>
      <Title order={2}>{isSale ? 'Edit sale' : editing ? 'Edit order' : 'New order'}</Title>

      <Paper withBorder p="md" radius="md">
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <ReferenceSelect
            collectionId={collectionId}
            kind="retailer"
            label={isSale ? 'Sold to / through' : 'Bought from'}
            placeholder={isSale ? 'eBay, a show, a club member…' : 'Store, website, show vendor…'}
            value={retailerId}
            onChange={(id) => {
              setRetailerId(id);
              if (editing || currencyTouched) return;
              const shop = retailers.data?.find((r) => r.id === id);
              const usual = typeof shop?.defaultCurrency === 'string' ? shop.defaultCurrency : null;
              setCurrency(usual ?? base);
            }}
          />
          <TextInput label="Order #" value={orderNumber} onChange={(e) => setOrderNumber(e.currentTarget.value)} />
          <TextInput
            label="Date"
            placeholder="2026-11-25"
            value={orderedOn}
            error={errors.orderedOn}
            onChange={(e) => setOrderedOn(e.currentTarget.value)}
          />
          {!isSale && (
            <Select
              label="Status"
              data={(status === 'draft' ? [...STATUSES, 'draft' as const] : STATUSES).map((s) => ({
                value: s,
                label: ORDER_STATUS_LABELS[s],
              }))}
              value={status}
              allowDeselect={false}
              onChange={(v) => setStatus((v ?? 'complete') as OrderStatus)}
            />
          )}
          <Select
            label="Currency"
            description={
              foreign
                ? 'The currency on the receipt. You give the card amount below.'
                : 'Change only if you paid in another currency (e.g. cash abroad).'
            }
            data={currencyOptions(base)}
            value={cur}
            searchable
            allowDeselect={false}
            onChange={(v) => {
              setCurrency(v ?? base);
              setCurrencyTouched(true);
            }}
          />
        </SimpleGrid>
      </Paper>

      <Paper withBorder p="md" radius="md">
        <Title order={5} mb="sm">
          {isSale ? 'What you sold' : 'What you bought'}
        </Title>
        <Stack gap="xs">
          {lines.map((l) => (
            <Group key={l.key} align="flex-start" wrap="nowrap" gap="xs">
              {l.kind === 'item' && isSale ? (
                <Text size="sm" style={{ flex: 1 }} pt={6}>
                  {itemOptions.find((o) => o.value === l.itemId)?.label ?? 'Item'}
                </Text>
              ) : l.kind === 'expense' ? (
                <Group gap="xs" style={{ flex: 1 }} wrap="nowrap" align="flex-start">
                  <ReferenceSelect
                    collectionId={collectionId}
                    kind="expense_category"
                    placeholder="Category"
                    value={l.expenseCategoryId}
                    onChange={(v) => setLine(l.key, { expenseCategoryId: v })}
                    w={{ base: 120, sm: 180 }}
                  />
                  <TextInput
                    placeholder="What, e.g. 2 gal. earth paint"
                    value={l.description}
                    onChange={(e) => setLine(l.key, { description: e.currentTarget.value })}
                    error={errors[`line-${l.key}`]}
                    style={{ flex: 1 }}
                  />
                </Group>
              ) : l.kind === 'item' ? (
                <Select
                  placeholder="Pick an item…"
                  searchable
                  limit={50}
                  nothingFoundMessage="No such item. Use “New item” below."
                  data={itemOptions.filter((o) => o.value === l.itemId || !usedItems.has(o.value))}
                  value={l.itemId}
                  onChange={(v) =>
                    setLine(l.key, { itemId: v, ...(l.totalMinor == null ? { totalMinor: priceOf(v) } : {}) })
                  }
                  error={errors[`line-${l.key}`]}
                  style={{ flex: 1 }}
                />
              ) : (
                <Group gap="xs" style={{ flex: 1 }} wrap="nowrap" align="flex-start">
                  <TextInput
                    placeholder="Parts, e.g. Kadee #58 couplers"
                    value={l.description}
                    onChange={(e) => setLine(l.key, { description: e.currentTarget.value })}
                    error={errors[`line-${l.key}`]}
                    style={{ flex: 1 }}
                  />
                  <NumberInput
                    aria-label="Quantity"
                    min={1}
                    max={100000}
                    w={80}
                    value={l.quantity}
                    onChange={(v) => setLine(l.key, { quantity: typeof v === 'number' && v >= 1 ? v : 1 })}
                  />
                </Group>
              )}
              <MoneyInput
                aria-label="Price"
                placeholder="Price"
                currency={cur}
                w={{ base: 96, sm: 140 }}
                value={asMoney(l.totalMinor)}
                onChange={(m) => setLine(l.key, { totalMinor: money(m) })}
              />
              {!(isSale && l.kind === 'item') && (
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  mt={6}
                  aria-label="Remove line"
                  onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                >
                  <IconTrash size={16} />
                </ActionIcon>
              )}
            </Group>
          ))}
          {isSale && (
            <Text size="xs" c="dimmed">
              To sell more items, use Sell on them. To undo a sale, delete it from its page.
            </Text>
          )}
          <Group gap="xs" display={isSale ? 'none' : undefined}>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlus size={14} />}
              onClick={() => setLines((ls) => [...ls, blank('item')])}
            >
              Existing item
            </Button>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlus size={14} />}
              onClick={() => setQuickAddFor(newKey())}
            >
              New item
            </Button>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlus size={14} />}
              onClick={() => setSetAddFor(newKey())}
            >
              New set
            </Button>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlus size={14} />}
              onClick={() => setLines((ls) => [...ls, blank('parts')])}
            >
              Parts
            </Button>
            {spendOn && (
              <Button
                size="xs"
                variant="light"
                leftSection={<IconPlus size={14} />}
                onClick={() => setLines((ls) => [...ls, blank('expense')])}
              >
                Expense
              </Button>
            )}
          </Group>
          {!spendOn && editing && existing.data?.lines.some((l) => l.kind === 'expense') && (
            <Text size="xs" c="dimmed">
              This order also has expense lines; they are kept as they are.
            </Text>
          )}
        </Stack>
      </Paper>

      <Paper withBorder p="md" radius="md">
        <Title order={5} mb="sm">
          Shipping, tax and total
        </Title>
        <SimpleGrid cols={{ base: 2, sm: 4 }}>
          <MoneyInput
            label={isSale ? 'Shipping charged' : 'Shipping'}
            currency={cur}
            value={asMoney(shipping)}
            onChange={(m) => setShipping(money(m))}
          />
          <MoneyInput
            label={isSale ? 'Tax collected' : 'Tax'}
            currency={cur}
            value={asMoney(tax)}
            onChange={(m) => setTax(money(m))}
          />
          <MoneyInput label="Fees" currency={cur} value={asMoney(fees)} onChange={(m) => setFees(money(m))} />
          <MoneyInput
            label="Discount"
            currency={cur}
            value={asMoney(discount)}
            onChange={(m) => setDiscount(money(m))}
          />
          {isSale && (
            <>
              <MoneyInput
                label="Postage you paid"
                currency={cur}
                value={asMoney(postage)}
                onChange={(m) => setPostage(money(m))}
              />
              <MoneyInput
                label="Actually received"
                description="If you know it"
                currency={cur}
                value={asMoney(netReceived)}
                onChange={(m) => setNetReceived(money(m))}
              />
            </>
          )}
        </SimpleGrid>
        <SimpleGrid cols={{ base: 1, sm: 2 }} mt="sm">
          <Select
            label="Split shipping, tax and fees"
            data={[
              { value: 'by_price', label: 'By price (pricier items carry more)' },
              { value: 'even', label: 'Evenly across lines' },
            ]}
            value={allocation}
            allowDeselect={false}
            onChange={(v) => setAllocation((v ?? 'by_price') as 'even' | 'by_price')}
          />
          <div>
            <MoneyInput
              label={isSale ? 'Buyer paid' : 'Total'}
              description={totalTouched ? 'As on the receipt' : 'Follows the lines until you type your own'}
              currency={cur}
              value={asMoney(shownTotal)}
              error={errors.total}
              onChange={(m) => {
                setTotalTouched(true);
                setTotal(money(m));
              }}
            />
            {totalTouched && shownTotal !== calculated && (
              <Text size="xs" mt={4}>
                Lines and extras come to {formatMoney(calculated, cur)}.{' '}
                <Anchor component="button" type="button" size="xs" onClick={() => setTotalTouched(false)}>
                  Use that
                </Anchor>
              </Text>
            )}
          </div>
        </SimpleGrid>
        {foreign && (
          <Alert color="blue" variant="light" mt="md" title={`What did it cost you in ${base}?`}>
            <Text size="sm" mb="xs">
              The amount on your card statement, or your own conversion if you paid cash. Item costs and totals use this
              number.
            </Text>
            <MoneyInput
              aria-label={`Cost in ${base}`}
              currency={base}
              w={180}
              value={totalBase == null ? null : { amountMinor: totalBase, currency: base }}
              onChange={(m) => setTotalBase(m?.amountMinor ?? null)}
              error={errors.totalBaseMinor}
            />
          </Alert>
        )}
        <Textarea
          label="Notes"
          mt="md"
          autosize
          minRows={2}
          value={notes}
          onChange={(e) => setNotes(e.currentTarget.value)}
        />
      </Paper>

      <Group justify="flex-end">
        <Button variant="default" component={Link} to=".." relative="path">
          Cancel
        </Button>
        <Button loading={busy} onClick={save}>
          {isSale ? 'Save sale' : editing ? 'Save order' : 'Add order'}
        </Button>
      </Group>

      <QuickItemModal
        opened={quickAddFor !== null}
        collectionId={collectionId}
        acquiredOn={/^\d{4}-\d{2}-\d{2}$/.test(orderedOn) ? orderedOn : todayLocal()}
        defaultStatus={status === 'open' ? 'preordered' : 'owned'}
        onClose={() => setQuickAddFor(null)}
        onCreated={(itemId) => {
          setLines((ls) => [
            // A blank item line (the starting one) is filled instead of adding another.
            ...ls.filter((l) => !(l.kind === 'item' && !l.itemId && l.totalMinor == null)),
            { ...blank('item'), key: quickAddFor ?? newKey(), itemId },
          ]);
          setQuickAddFor(null);
        }}
      />
      <Modal opened={setAddFor !== null} onClose={() => setSetAddFor(null)} title="New set on this order" size="xl">
        <Text size="sm" c="dimmed" mb="sm">
          A starter set or multi-pack. Put the set's price on its order line; it's split across what's inside.
        </Text>
        {setAddFor !== null && (
          <SetForm
            collectionId={collectionId}
            order={{
              acquiredOn: /^\d{4}-\d{2}-\d{2}$/.test(orderedOn) ? orderedOn : todayLocal(),
              defaultStatus: status === 'open' ? 'preordered' : 'owned',
            }}
            onCancel={() => setSetAddFor(null)}
            onSaved={(itemId) => {
              setLines((ls) => [
                ...ls.filter((l) => !(l.kind === 'item' && !l.itemId && l.totalMinor == null)),
                { ...blank('item'), key: setAddFor ?? newKey(), itemId },
              ]);
              setSetAddFor(null);
            }}
          />
        )}
      </Modal>
    </Stack>
  );
}
