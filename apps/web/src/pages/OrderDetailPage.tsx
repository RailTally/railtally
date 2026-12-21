// Order page (roadmap 2.1–2.2): a read view with an Edit button (decided 2026-11-25), like
// items. Shows each line with its share of shipping, tax and fees, the payments, and the
// balance due. Payments are added and removed here without opening Edit.

import {
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  Menu,
  Modal,
  ScrollArea,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconChevronDown, IconEdit, IconPackageImport, IconPlus, IconTrash, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { type AttachmentLink, Attachments, fileUrl } from '../components/Attachments.tsx';
import { BillItemsModal } from '../components/BillItemsModal.tsx';
import { Card, Fact } from '../components/Facts.tsx';
import { FileButton } from '../components/FileButton.tsx';
import { DayInput, InputGuard, type Money, MoneyInput, useInputGuard } from '../components/inputs.tsx';
import { LoadError } from '../components/LoadError.tsx';
import { Loading } from '../components/Loading.tsx';
import i18n from '../i18n/index.ts';
import { ApiError, api, apiUpload, inCollection } from '../lib/api.ts';
import { useCollections } from '../lib/auth.ts';
import { todayLocal } from '../lib/dates.ts';
import { formatMoney } from '../lib/money.ts';
import {
  LINE_KIND_LABELS,
  ORDER_STATUS_COLORS,
  ORDER_STATUS_LABELS,
  type OrderLine,
  type OrderView,
  orderDate,
  PAYMENT_KIND_LABELS,
  type Payment,
  type PaymentKind,
  useOrder,
} from '../lib/orders.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { type ItemSummary, useItemSummaries, useReferenceList } from '../lib/queries.ts';
import { uuidv7 } from '../lib/uuid.ts';
import { roadLabel } from './ItemsPage.tsx';

/**
 * An item as order lines name it: maker and product number first, as invoices list them, so a
 * line can be checked against the invoice ("Kato 20-150 · 718mm Radius 15° Curve Track"). A part
 * the name already holds isn't repeated.
 */
/**
 * Whether a name already holds a maker or number as a whole word: "Atlas Boxcar" holds Atlas,
 * but "40' Boxcar" doesn't hold number 40, "Radius 15°" doesn't hold 15, and "Surface" doesn't
 * hold ACE (Antigravity review of 11ba0c8).
 */
function holdsWord(name: string, part: string): boolean {
  const n = name.toLowerCase();
  const p = part.toLowerCase();
  const edge = (c: string | undefined) => c === undefined || !/[\p{L}\p{N}°'-]/u.test(c);
  for (let at = n.indexOf(p); at !== -1; at = n.indexOf(p, at + 1)) {
    if (edge(n[at - 1]) && edge(n[at + p.length])) return true;
  }
  return false;
}

export function itemLabel(i: ItemSummary | undefined): string {
  if (!i) return i18n.t('orders:detail.item');
  const name = i.displayName ?? i.productName ?? i18n.t('orders:detail.unnamed');
  const product = [i.manufacturerName, i.catalogNumber]
    .filter((p): p is string => !!p && !holdsWord(name, p))
    .join(' ');
  const road = roadLabel(i);
  return [product, name, road && !name.includes(road) ? road : null].filter(Boolean).join(' · ');
}

export function OrderDetailPage() {
  const { collectionId = '', orderId = '' } = useParams();
  const { t } = useTranslation(['orders', 'common']);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const order = useOrder(collectionId, orderId);
  const items = useItemSummaries(collectionId, { statuses: [] });
  const retailers = useReferenceList(collectionId, 'retailer', { hidden: true });
  const expenseCats = useReferenceList(collectionId, 'expense_category', { hidden: true });
  const role = useCollections(true).data?.find((c) => c.id === collectionId)?.role;
  const [dialog, setDialog] = useState<'payment' | 'delete' | 'bill' | null>(null);
  const [editingPayment, setEditingPayment] = useState<Payment | null>(null);

  // The order's number when it has one, else the heading's shop and date.
  const titleOrder = order.data;
  const titleShop = retailers.data?.find((r) => r.id === titleOrder?.retailerId)?.name;
  const titleSale = titleOrder?.direction === 'sale';
  usePageTitle(
    order.isError
      ? t('common:loadFailed.pageTitle')
      : !titleOrder
        ? null
        : titleOrder.orderNumber
          ? t(titleSale ? 'detail.salePageTitleNumber' : 'detail.orderNumber', { number: titleOrder.orderNumber })
          : t('detail.pageTitleDated', {
              what: titleSale
                ? titleShop
                  ? t('detail.saleTo', { name: titleShop })
                  : t('detail.sale')
                : (titleShop ?? t('detail.order')),
              date: orderDate(titleOrder.orderedOn),
            }),
  );
  if (order.isError) return <LoadError error={order.error} retry={() => order.refetch()} />;
  if (!order.data) return <Loading />;
  const o = order.data;
  const canEdit = role !== 'viewer' && !o.deletedAt;
  const retailer = retailers.data?.find((r) => r.id === o.retailerId)?.name;
  const byId = new Map((items.data ?? []).map((i) => [i.id, i]));
  const money = (minor: number | null | undefined) => formatMoney(minor, o.currency);
  const foreign = o.currency !== o.baseCurrency;
  const hasPayments = o.payments.length > 0;

  const refresh = async (next?: OrderView) => {
    if (next) queryClient.setQueryData([collectionId, 'order', orderId], next);
    await queryClient.invalidateQueries({ queryKey: [collectionId, 'orders'] });
    await queryClient.invalidateQueries({ queryKey: [collectionId, 'item'] });
    await queryClient.invalidateQueries({ queryKey: [collectionId, 'items'] });
  };

  const removePayment = async (paymentId: string) => {
    try {
      await refresh(
        await api<OrderView>(inCollection(collectionId, `/orders/${orderId}/payments/${paymentId}`), {
          method: 'DELETE',
        }),
      );
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('detail.removeFailed') });
    }
  };

  const lineName = (l: OrderLine) => {
    if (l.kind === 'item') {
      const listed = l.itemId ? byId.get(l.itemId) : undefined;
      // Items in the trash aren't in the item lists: the order line carries the name.
      return listed || !l.itemName ? itemLabel(listed) : l.itemName;
    }
    const cat = expenseCats.data?.find((c) => c.id === l.expenseCategoryId)?.name;
    return l.description ?? cat ?? LINE_KIND_LABELS[l.kind];
  };
  // Show a split column only when something was split into it.
  const cols = [
    { key: 'allocShippingMinor' },
    { key: 'allocTaxMinor' },
    { key: 'allocFeesMinor' },
    { key: 'allocDiscountMinor' },
  ] as const;
  const isSale = o.direction === 'sale';
  const shownCols = isSale ? [] : cols.filter((c) => o.lines.some((l) => l[c.key] !== 0));
  // Items on it still waiting to arrive: it's (partly) a preorder.
  const hasPreorders = !isSale && o.lines.some((l) => l.itemStatus === 'preordered');
  // Paid and still to pay per line: on preorders, or when something is owed and there is more
  // than one line to tell apart.
  const showOwed = !isSale && (hasPreorders || (o.balanceDueMinor > 0 && o.lines.length > 1));
  const canBill = canEdit && !isSale && o.status !== 'cancelled' && o.status !== 'draft';
  // Refunds that lowered a line's cost get their own column; Cost is then after them.
  const showRefunds = !isSale && o.lines.some((l) => l.refundMinor !== 0);
  const gain = (minor: number | null) =>
    minor == null ? (
      <Text span c="dimmed" size="sm">
        {t('detail.unknown')}
      </Text>
    ) : (
      <Text span size="sm" fw={600} c={minor < 0 ? 'red' : 'green'}>
        {minor < 0 ? '−' : '+'}
        {formatMoney(Math.abs(minor), o.baseCurrency)}
      </Text>
    );
  const totalGain = o.lines.every((l) => l.kind !== 'item' || l.gainMinor != null)
    ? o.lines.reduce((a, l) => a + (l.gainMinor ?? 0), 0)
    : null;

  return (
    <Stack>
      <Anchor component={Link} to={isSale ? '..?tab=sales' : '..'} relative="path" size="sm">
        {isSale ? t('detail.backSales') : t('detail.backOrders')}
      </Anchor>
      <Group justify="space-between" align="flex-start">
        <div>
          <Title order={2}>
            {isSale
              ? retailer
                ? t('detail.saleTo', { name: retailer })
                : t('detail.sale')
              : (retailer ?? t('detail.order'))}{' '}
            · {orderDate(o.orderedOn)}
          </Title>
          <Group gap="xs" mt={4}>
            <Badge variant="light" color={ORDER_STATUS_COLORS[o.status]}>
              {ORDER_STATUS_LABELS[o.status]}
            </Badge>
            {hasPreorders && (
              <Badge variant="light" color="violet">
                {t('detail.preorder')}
              </Badge>
            )}
            {o.orderNumber && (
              <Text size="sm" c="dimmed">
                {t('detail.orderNumber', { number: o.orderNumber })}
              </Text>
            )}
            {o.deletedAt && (
              <Badge color="red" variant="light">
                {t('detail.inTrash')}
              </Badge>
            )}
          </Group>
        </div>
        {canEdit && (
          <Group gap="xs">
            <Button component={Link} to="edit" leftSection={<IconEdit size={16} />}>
              {t('detail.edit')}
            </Button>
            <Menu position="bottom-end">
              <Menu.Target>
                <Button variant="default" px="xs" aria-label={t('detail.more')}>
                  <IconChevronDown size={16} />
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                {canBill && (
                  <Menu.Item leftSection={<IconPackageImport size={16} />} onClick={() => setDialog('bill')}>
                    {t('detail.addPreordered')}
                  </Menu.Item>
                )}
                <Menu.Item color="red" leftSection={<IconTrash size={16} />} onClick={() => setDialog('delete')}>
                  {isSale ? t('detail.deleteSale') : t('detail.deleteOrder')}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        )}
      </Group>

      {o.status === 'draft' && canEdit && !o.deletedAt && <DraftOrderBar collectionId={collectionId} orderId={o.id} />}

      {o.warnings
        .filter((w) => w.code !== 'subtotal_mismatch')
        .map((w) => (
          <Alert key={w.code} color="brass" variant="light">
            {w.message}
            {w.expected != null &&
              w.actual != null &&
              t('detail.calculated', { expected: money(w.expected), actual: money(w.actual) })}
          </Alert>
        ))}

      <ScrollArea>
        <Table verticalSpacing={6} miw={560}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('detail.what')}</Table.Th>
              <Table.Th ta="right">{t('detail.price')}</Table.Th>
              {shownCols.map((c) => (
                <Table.Th key={c.key} ta="right">
                  {t(`detail.col.${c.key}`)}
                </Table.Th>
              ))}
              {isSale ? (
                <>
                  <Table.Th ta="right">{t('detail.cash')}</Table.Th>
                  <Table.Th ta="right">{t('detail.gain')}</Table.Th>
                </>
              ) : (
                <>
                  {showRefunds && <Table.Th ta="right">{t('detail.refunded')}</Table.Th>}
                  <Table.Th ta="right">{t('detail.cost')}</Table.Th>
                  {foreign && <Table.Th ta="right">{t('detail.inBase', { currency: o.baseCurrency })}</Table.Th>}
                  {showOwed && (
                    <>
                      <Table.Th ta="right">{t('detail.paidCol')}</Table.Th>
                      <Table.Th ta="right">{t('detail.owed')}</Table.Th>
                    </>
                  )}
                </>
              )}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {o.lines.map((l) => (
              <Table.Tr key={l.id}>
                <Table.Td>
                  {l.kind === 'item' && l.itemId ? (
                    <Anchor component={Link} to={`../../items/${l.itemId}`} relative="path">
                      {lineName(l)}
                    </Anchor>
                  ) : (
                    lineName(l)
                  )}
                  {l.quantity > 1 && (
                    <Text span c="dimmed" size="sm">
                      {t('detail.times', { count: l.quantity })}
                    </Text>
                  )}
                  {l.kind !== 'item' && (
                    <Badge ml="xs" size="xs" variant="light" color="gray">
                      {LINE_KIND_LABELS[l.kind]}
                    </Badge>
                  )}
                  {l.itemInTrash && (
                    <Badge ml="xs" size="xs" variant="light" color="red">
                      {t('detail.inTrash')}
                    </Badge>
                  )}
                  {!isSale && l.shipsLater && (
                    <Badge ml="xs" size="xs" variant="light" color="gray">
                      {t('detail.shipsLater')}
                    </Badge>
                  )}
                  {!isSale && !l.itemInTrash && l.itemStatus === 'preordered' && (
                    <Badge ml="xs" size="xs" variant="light" color="violet">
                      {t('detail.waiting')}
                    </Badge>
                  )}
                  {l.fromOrder && (
                    <Text size="xs" c="dimmed">
                      <Anchor component={Link} to={`../${l.fromOrder.id}`} relative="path" inherit>
                        {l.fromOrder.orderNumber
                          ? t('detail.preorderedOn', { number: l.fromOrder.orderNumber })
                          : t('detail.preorderedOnOther')}
                      </Anchor>
                    </Text>
                  )}
                </Table.Td>
                <Table.Td ta="right">{money(l.lineTotalMinor)}</Table.Td>
                {shownCols.map((c) => (
                  <Table.Td key={c.key} ta="right" c="dimmed">
                    {c.key === 'allocDiscountMinor' ? `−${money(l[c.key])}` : money(l[c.key])}
                  </Table.Td>
                ))}
                {isSale ? (
                  <>
                    <Table.Td ta="right" fw={600}>
                      {money(l.proceedsMinor)}
                    </Table.Td>
                    <Table.Td ta="right">{l.kind === 'item' ? gain(l.gainMinor) : null}</Table.Td>
                  </>
                ) : (
                  <>
                    {showRefunds && (
                      <Table.Td ta="right" c="green">
                        {l.refundMinor ? `−${money(l.refundMinor)}` : '—'}
                      </Table.Td>
                    )}
                    <Table.Td ta="right" fw={600}>
                      {money(l.costMinor - l.refundMinor)}
                    </Table.Td>
                    {foreign && <Table.Td ta="right">{formatMoney(l.costBaseMinor, o.baseCurrency)}</Table.Td>}
                    {showOwed && (
                      <>
                        <Table.Td ta="right">{money(l.paidMinor)}</Table.Td>
                        <Table.Td ta="right" c={l.balanceDueMinor > 0 ? 'red' : undefined}>
                          {money(l.balanceDueMinor)}
                        </Table.Td>
                      </>
                    )}
                  </>
                )}
              </Table.Tr>
            ))}
            {o.lines.length === 0 && (
              <Table.Tr>
                <Table.Td colSpan={3 + shownCols.length + (foreign ? 1 : 0) + (showOwed ? 2 : 0)}>
                  <Text c="dimmed" size="sm">
                    {t('detail.empty')}
                  </Text>
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </ScrollArea>

      {o.billedElsewhere.length > 0 && (
        <Alert variant="light" color="gray" title={t('detail.billedElsewhere')}>
          <Stack gap={2}>
            {o.billedElsewhere.map((b) => (
              <Text key={b.lineId} size="sm">
                {itemLabel(b.itemId ? byId.get(b.itemId) : undefined)} ·{' '}
                <Anchor component={Link} to={`../${b.orderId}`} relative="path" inherit>
                  {b.orderNumber ? t('detail.billedOn', { number: b.orderNumber }) : t('detail.billedOnOther')}
                </Anchor>{' '}
                · {money(b.lineTotalMinor)}
              </Text>
            ))}
          </Stack>
        </Alert>
      )}

      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        {isSale ? (
          <Card title={t('detail.totals')}>
            <Fact label={t('detail.salePrices')} value={money(o.linesTotalMinor)} />
            {o.discountMinor !== 0 && <Fact label={t('detail.discount')} value={`−${money(o.discountMinor)}`} />}
            {o.shippingMinor !== 0 && <Fact label={t('detail.shippingCharged')} value={money(o.shippingMinor)} />}
            {o.taxMinor !== 0 && (
              <Fact label={t('detail.taxCollected')} value={t('detail.passedOn', { amount: money(o.taxMinor) })} />
            )}
            <Fact label={t('detail.buyerPaid')} value={money(o.totalMinor)} />
            {o.feesMinor !== 0 && <Fact label={t('detail.fees')} value={`−${money(o.feesMinor)}`} />}
            {o.shippingCostMinor !== 0 && <Fact label={t('detail.postage')} value={`−${money(o.shippingCostMinor)}`} />}
            {o.netReceivedMinor != null && <Fact label={t('detail.received')} value={money(o.netReceivedMinor)} />}
            <Fact label={t('detail.cash')} value={<b>{money(o.netProceedsMinor)}</b>} />
            <Fact label={t('detail.gain')} value={gain(totalGain)} />
            <Fact label={t('detail.notes')} value={o.notes} />
          </Card>
        ) : (
          <Card title={t('detail.totals')}>
            <Fact label={t('detail.itemsParts')} value={money(o.linesTotalMinor)} />
            {o.shippingMinor !== 0 && <Fact label={t('detail.shipping')} value={money(o.shippingMinor)} />}
            {o.taxMinor !== 0 && <Fact label={t('detail.tax')} value={money(o.taxMinor)} />}
            {o.feesMinor !== 0 && <Fact label={t('detail.fees')} value={money(o.feesMinor)} />}
            {o.discountMinor !== 0 && <Fact label={t('detail.discount')} value={`−${money(o.discountMinor)}`} />}
            <Fact label={t('detail.total')} value={<b>{money(o.totalMinor)}</b>} />
            {o.costRefundMinor !== 0 && (
              <>
                <Fact label={t('detail.refunds')} value={`−${money(o.costRefundMinor)}`} />
                <Fact label={t('detail.afterRefunds')} value={<b>{money(o.netTotalMinor)}</b>} />
              </>
            )}
            {foreign && (
              <Fact
                label={t('detail.costIn', { currency: o.baseCurrency })}
                value={
                  o.totalBaseMinor == null ? (
                    <Text span c="red" size="sm">
                      {t('detail.notEntered')}
                    </Text>
                  ) : (
                    formatMoney(o.totalBaseMinor, o.baseCurrency)
                  )
                }
              />
            )}
            <Fact
              label={t('detail.split')}
              value={o.allocationMethod === 'by_price' ? t('detail.byPrice') : t('detail.evenly')}
            />
            <Fact label={t('detail.notes')} value={o.notes} />
          </Card>
        )}
        <Card
          title={t('detail.payments')}
          action={
            canEdit && (
              <Button
                size="xs"
                variant="light"
                leftSection={<IconPlus size={14} />}
                onClick={() => setDialog('payment')}
              >
                {t('detail.payment')}
              </Button>
            )
          }
        >
          {o.payments.map((p) => (
            <Group key={p.id} justify="space-between" wrap="nowrap">
              <Text size="sm">
                {orderDate(p.paidOn)} · {PAYMENT_KIND_LABELS[p.kind]}
                {p.orderLineId && (
                  <Text span c="dimmed" size="sm">
                    {t('detail.paymentFor', {
                      item: (() => {
                        const line = o.lines.find((l) => l.id === p.orderLineId);
                        return line ? lineName(line) : '';
                      })(),
                    })}
                  </Text>
                )}
                {p.reference && (
                  <Text span c="dimmed" size="sm">
                    {t('detail.shopOrder', { number: p.reference })}
                  </Text>
                )}
                {p.receiptLinkId && (
                  <PaymentReceipt collectionId={collectionId} orderId={o.id} linkId={p.receiptLinkId} />
                )}
                {p.method && (
                  <Text span c="dimmed" size="sm">
                    {' '}
                    · {p.method}
                  </Text>
                )}
                {p.note && (
                  <Text span c="dimmed" size="sm">
                    {' '}
                    · {p.note}
                  </Text>
                )}
                {p.leftOutOfSpending && (
                  <Text span c="dimmed" size="sm">
                    {' '}
                    · {t('detail.leftOut')}
                  </Text>
                )}
              </Text>
              <Group gap={4} wrap="nowrap">
                <Text size="sm" c={p.kind === 'refund' ? 'green' : undefined}>
                  {p.kind === 'refund' ? '−' : ''}
                  {formatMoney(p.amountMinor, p.currency)}
                </Text>
                {canEdit && (
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="gray"
                    aria-label={t('detail.editPayment')}
                    onClick={() => setEditingPayment(p)}
                  >
                    <IconEdit size={14} />
                  </Button>
                )}
                {canEdit && (
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="gray"
                    aria-label={t('detail.removePayment')}
                    onClick={() => removePayment(p.id)}
                  >
                    <IconX size={14} />
                  </Button>
                )}
              </Group>
            </Group>
          ))}
          {!hasPayments && (
            <Text size="sm" c="dimmed">
              {o.status === 'complete' || o.status === 'cancelled' ? t('detail.paidInFull') : t('detail.noPayments')}
            </Text>
          )}
          <Group justify="space-between" mt="xs">
            <Text fw={600}>{t('detail.balance')}</Text>
            <Text fw={600} c={o.balanceDueMinor > 0 ? 'red' : undefined}>
              {o.balanceDueMinor < 0
                ? t('detail.overpaid', { amount: money(-o.balanceDueMinor) })
                : money(o.balanceDueMinor)}
            </Text>
          </Group>
        </Card>
      </SimpleGrid>

      <Attachments collectionId={collectionId} target="order" targetId={o.id} canEdit={canEdit} />

      <PaymentModal
        opened={dialog === 'payment' || editingPayment !== null}
        order={o}
        lineName={lineName}
        payment={editingPayment}
        onClose={() => {
          setDialog(null);
          setEditingPayment(null);
        }}
        onSaved={async (next) => {
          setDialog(null);
          setEditingPayment(null);
          await refresh(next);
        }}
      />
      {dialog === 'bill' && (
        <BillItemsModal
          collectionId={collectionId}
          order={o}
          items={items.data ?? []}
          retailerName={retailer}
          onClose={() => setDialog(null)}
          onDone={async (next) => {
            await refresh(next);
            await queryClient.invalidateQueries({ queryKey: [collectionId, 'order'] });
          }}
        />
      )}
      <Modal opened={dialog === 'delete'} onClose={() => setDialog(null)} title={t('detail.deleteTitle')}>
        <Stack>
          <Text size="sm">{t('detail.deleteBody')}</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setDialog(null)}>
              {t('detail.cancel')}
            </Button>
            <Button
              color="red"
              onClick={async () => {
                try {
                  await api(inCollection(collectionId, `/orders/${orderId}`), { method: 'DELETE' });
                  await refresh();
                  notifications.show({ message: t('detail.deleted') });
                  navigate('..', { relative: 'path' });
                } catch (err) {
                  notifications.show({
                    color: 'red',
                    message: err instanceof ApiError ? err.message : t('detail.deleteFailed'),
                  });
                }
              }}
            >
              {t('detail.delete')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

const PAYMENT_KINDS: PaymentKind[] = ['deposit', 'payment', 'balance', 'refund', 'adjustment'];

/** The order's files (its receipts box), shared with the Attachments card. */
function useOrderFiles(collectionId: string, orderId: string) {
  return useQuery({
    queryKey: [collectionId, 'attachments', 'order', orderId],
    queryFn: async () =>
      (
        await api<{ items: AttachmentLink[] }>(
          inCollection(collectionId, `/attachments?target=order&targetId=${orderId}`),
        )
      ).items,
  });
}

/** A payment's receipt, as a link to the file. */
function PaymentReceipt({ collectionId, orderId, linkId }: { collectionId: string; orderId: string; linkId: string }) {
  const { t } = useTranslation('orders');
  const file = useOrderFiles(collectionId, orderId).data?.find((l) => l.id === linkId);
  if (!file) return null;
  return (
    <>
      {' · '}
      <Anchor href={fileUrl(collectionId, file.attachment.id)} target="_blank" size="sm">
        {t('detail.receipt')}
      </Anchor>
    </>
  );
}

/**
 * Add a payment, or edit one (`payment`): then only its shop order #, receipt, method, note and
 * item change; the amount stays as recorded (remove and re-add to correct it). On an order with
 * more than one line, a payment can be for one item (a preorder's deposit) or the whole order.
 */
/** The fields of `next` that differ from the payment as it was when the dialog opened. */
export function changedFrom(payment: Payment, next: Partial<Payment>): Partial<Payment> {
  return Object.fromEntries(
    Object.entries(next).filter(([k, v]) => payment[k as keyof Payment] !== v),
  ) as Partial<Payment>;
}

export function PaymentModal({
  opened,
  order,
  lineName,
  payment,
  onClose,
  onSaved,
}: {
  opened: boolean;
  order: OrderView;
  lineName: (l: OrderLine) => string;
  payment?: Payment | null;
  onClose: () => void;
  onSaved: (o: OrderView) => void;
}) {
  const { t } = useTranslation('orders');
  const queryClient = useQueryClient();
  const files = useOrderFiles(order.collectionId, order.id);
  const today = todayLocal();
  const firstKind: PaymentKind = order.payments.length === 0 && order.status === 'open' ? 'deposit' : 'balance';
  const [kind, setKind] = useState<PaymentKind>(firstKind);
  const [paidOn, setPaidOn] = useState(today);
  const [amount, setAmount] = useState<Money | null>(null);
  // Bumped by "Use the balance": a fresh amount box, so invalid text typed before is replaced.
  const [amountBox, setAmountBox] = useState(0);
  const guard = useInputGuard();
  const [method, setMethod] = useState('');
  const [note, setNote] = useState('');
  const [reference, setReference] = useState('');
  const [receiptLinkId, setReceiptLinkId] = useState<string | null>(null);
  /** The line (item) it's for; null = the whole order. */
  const [lineId, setLineId] = useState<string | null>(null);
  /** Money that wasn't the person's own, such as a gift card: left out of Reports → Spending. */
  const [leftOut, setLeftOut] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  // A new payment carries a request id. After a save that got no answer (it may have been
  // recorded), the next save keeps that id even if details were corrected meanwhile, so the
  // server records the payment once (Codex review of cb05a98); it's let go once the server
  // answers, or the dialog closes.
  // Tied to the order: the dialog stays mounted when the page moves to another order.
  const unansweredId = useRef<{ id: string; orderId: string } | null>(null);
  if (payment && loadedFor !== payment.id) {
    setLoadedFor(payment.id);
    setMethod(payment.method ?? '');
    setNote(payment.note ?? '');
    setReference(payment.reference ?? '');
    setReceiptLinkId(payment.receiptLinkId);
    setLineId(payment.orderLineId);
    setLeftOut(payment.leftOutOfSpending);
    setPaidOn(payment.paidOn);
    setAmount({ amountMinor: payment.amountMinor, currency: payment.currency });
    setAmountBox((n) => n + 1);
  }

  // "Use the balance due" offers what's owed on the chosen item, or on the whole order.
  const dueHere = lineId ? (order.lines.find((l) => l.id === lineId)?.balanceDueMinor ?? 0) : order.balanceDueMinor;

  const reset = () => {
    setKind(firstKind);
    setPaidOn(today);
    setAmount(null);
    setMethod('');
    setNote('');
    setReference('');
    setReceiptLinkId(null);
    setLineId(null);
    setLeftOut(false);
    setLoadedFor(null);
    setError(null);
    unansweredId.current = null;
  };

  // Upload a receipt into the order's receipts box and use it for this payment.
  const uploadReceipt = async (file: File | null) => {
    if (!file) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.set('file', file);
      form.set('target', 'order');
      form.set('targetId', order.id);
      form.set('tag', 'invoice');
      const { link } = await apiUpload<{ link: { id: string } }>(
        inCollection(order.collectionId, '/attachments'),
        form,
      );
      await queryClient.invalidateQueries({ queryKey: [order.collectionId, 'attachments', 'order', order.id] });
      setReceiptLinkId(link.id);
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('payment.uploadFailed') });
    } finally {
      setUploading(false);
    }
  };

  const save = async () => {
    if (payment) {
      if (guard.blocked()) return;
      if (!amount || amount.amountMinor <= 0) {
        setError(t('payment.needAmount'));
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) {
        setError(t('payment.dateFormat'));
        return;
      }
      setBusy(true);
      try {
        const next = await api<OrderView>(
          inCollection(order.collectionId, `/orders/${order.id}/payments/${payment.id}`),
          {
            method: 'PATCH',
            body: {
              // Only what was changed here, so a save from a dialog opened earlier doesn't put back
              // anything someone corrected meanwhile (Codex reviews of the payment edit).
              ...changedFrom(payment, {
                paidOn,
                amountMinor: amount.amountMinor,
                reference: reference.trim() || null,
                receiptLinkId,
                method: method.trim() || null,
                note: note.trim() || null,
                orderLineId: lineId,
                leftOutOfSpending: leftOut,
              }),
            },
          },
        );
        reset();
        onSaved(next);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : t('payment.saveFailed'));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (guard.blocked()) return;
    if (!amount || amount.amountMinor <= 0) {
      setError(t('payment.needAmount'));
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) {
      setError(t('payment.dateFormat'));
      return;
    }
    setBusy(true);
    try {
      const payload = {
        kind,
        paidOn,
        amountMinor: amount.amountMinor,
        method: method.trim() || null,
        note: note.trim() || null,
        reference: reference.trim() || null,
        receiptLinkId,
        orderLineId: lineId,
        leftOutOfSpending: kind !== 'refund' && leftOut,
      };
      const requestId = unansweredId.current?.orderId === order.id ? unansweredId.current.id : uuidv7();
      unansweredId.current = { id: requestId, orderId: order.id };
      const next = await api<OrderView>(inCollection(order.collectionId, `/orders/${order.id}/payments`), {
        method: 'POST',
        body: { ...payload, requestId },
      }).catch((err: unknown) => {
        // Only a refusal proves nothing was recorded (a 4xx: invalid, not found...); then the
        // next save is a new request. No answer, a 5xx (a proxy timing out after the save) or
        // "a different payment was recorded with this request" keep the id, so another click
        // can't record the payment twice; closing the dialog lets it go (plain Codex review of 7b91991).
        const refused =
          err instanceof ApiError &&
          err.status >= 400 &&
          err.status < 500 &&
          err.details.messageKey !== 'orders.paymentRequestReused';
        if (refused) unansweredId.current = null;
        throw err;
      });
      reset();
      onSaved(next);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('payment.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={() => {
        reset();
        onClose();
      }}
      title={payment ? t('payment.editTitle') : t('payment.addTitle')}
    >
      <InputGuard value={guard}>
        <Stack>
          {payment && (
            <Text size="sm">
              {t('payment.editBody', {
                kind: PAYMENT_KIND_LABELS[payment.kind],
                amount: formatMoney(payment.amountMinor, payment.currency),
                date: payment.paidOn,
              })}
            </Text>
          )}
          {!payment && (
            <Select
              label={t('payment.kind')}
              data={PAYMENT_KINDS.map((k) => ({ value: k, label: PAYMENT_KIND_LABELS[k] }))}
              value={kind}
              allowDeselect={false}
              onChange={(v) => setKind((v ?? 'payment') as PaymentKind)}
              description={kind === 'refund' ? t('payment.refundHint') : undefined}
            />
          )}
          <Group grow align="flex-start">
            <DayInput label={t('payment.date')} value={paidOn} onChange={setPaidOn} />
            <MoneyInput
              key={amountBox}
              label={t('payment.amount')}
              // A payment in another currency is edited in its own (Codex adversarial and
              // Antigravity reviews of 24178a5).
              currency={payment?.currency ?? order.currency}
              value={amount}
              onChange={setAmount}
            />
          </Group>
          {order.lines.length > 1 && (
            <Select
              label={t('payment.for')}
              description={t('payment.forHint')}
              data={[
                { value: '', label: t('payment.wholeOrder') },
                ...order.lines.map((l) => ({ value: l.id, label: lineName(l) })),
              ]}
              value={lineId ?? ''}
              allowDeselect={false}
              onChange={(v) => setLineId(v || null)}
            />
          )}
          {!payment && dueHere > 0 && kind !== 'refund' && (
            <Anchor
              size="sm"
              component="button"
              type="button"
              onClick={() => {
                setAmount({ amountMinor: dueHere, currency: order.currency });
                setAmountBox((n) => n + 1);
              }}
            >
              {t('payment.useBalance', { amount: formatMoney(dueHere, order.currency) })}
            </Anchor>
          )}
          <TextInput
            label={t('payment.paidWith')}
            placeholder={t('payment.paidWithPlaceholder')}
            value={method}
            onChange={(e) => setMethod(e.currentTarget.value)}
          />
          <TextInput
            label={t('payment.shopOrder')}
            description={t('payment.shopOrderHint')}
            placeholder={order.orderNumber ?? ''}
            value={reference}
            onChange={(e) => setReference(e.currentTarget.value)}
          />
          <Group align="flex-end" wrap="nowrap">
            <Select
              label={t('payment.receipt')}
              placeholder={(files.data ?? []).length ? t('payment.pickFile') : t('payment.noFiles')}
              data={(files.data ?? []).map((l) => ({
                value: l.id,
                label: l.caption ?? l.attachment.originalFilename ?? t('payment.file'),
              }))}
              value={receiptLinkId}
              onChange={setReceiptLinkId}
              clearable
              style={{ flex: 1 }}
            />
            <FileButton onChange={uploadReceipt} accept="application/pdf,image/*">
              {(props) => (
                <Button variant="default" loading={uploading} {...props}>
                  {t('payment.upload')}
                </Button>
              )}
            </FileButton>
          </Group>
          <TextInput label={t('payment.note')} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
          {(payment ? payment.kind : kind) !== 'refund' && (
            <Checkbox
              label={t('payment.leftOut')}
              description={t('payment.leftOutHint')}
              checked={leftOut}
              onChange={(e) => setLeftOut(e.currentTarget.checked)}
            />
          )}
          {error && (
            <Text c="red" size="sm">
              {error}
            </Text>
          )}
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => {
                reset();
                onClose();
              }}
            >
              {t('payment.cancel')}
            </Button>
            <Button loading={busy} onClick={save}>
              {payment ? t('payment.save') : t('payment.add')}
            </Button>
          </Group>
        </Stack>
      </InputGuard>
    </Modal>
  );
}

/**
 * A draft order made by Claude from a receipt (decided 2026-11-27): check it, attach the
 * receipt below, then approve it as arrived (items owned) or still on order (preordered),
 * or discard it (the order and its draft items go to the trash).
 */
function DraftOrderBar({ collectionId, orderId }: { collectionId: string; orderId: string }) {
  const { t } = useTranslation('orders');
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (what: string, fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(what);
    try {
      await fn();
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      after?.();
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('draft.failed') });
    } finally {
      setBusy(null);
    }
  };
  const approve = (arrived: boolean) =>
    run(arrived ? 'arrived' : 'coming', () =>
      api(inCollection(collectionId, `/orders/${orderId}/approve`), { method: 'POST', body: { arrived } }),
    );
  return (
    <Alert color="grape" variant="light" title={t('draft.title')}>
      <Text size="sm" mb="xs">
        {t('draft.body')}
      </Text>
      <Group gap="xs">
        <Button size="xs" loading={busy === 'arrived'} onClick={() => approve(true)}>
          {t('draft.arrived')}
        </Button>
        <Button size="xs" variant="light" loading={busy === 'coming'} onClick={() => approve(false)}>
          {t('draft.coming')}
        </Button>
        <Button
          size="xs"
          variant="subtle"
          color="red"
          loading={busy === 'discard'}
          onClick={() =>
            run(
              'discard',
              () => api(inCollection(collectionId, `/orders/${orderId}/discard`), { method: 'POST' }),
              () => navigate(`/c/${collectionId}/orders`),
            )
          }
        >
          {t('draft.discard')}
        </Button>
      </Group>
    </Alert>
  );
}
