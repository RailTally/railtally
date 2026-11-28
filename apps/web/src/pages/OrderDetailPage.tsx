// Order page (roadmap 2.1–2.2): a read view with an Edit button (decided 2026-11-25), like
// items. Shows each line with its share of shipping, tax and fees, the payments, and the
// balance due. Payments are added and removed here without opening Edit.

import {
  Alert,
  Anchor,
  Badge,
  Button,
  FileButton,
  Group,
  Loader,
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
import { IconChevronDown, IconEdit, IconPlus, IconTrash, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { type AttachmentLink, Attachments, fileUrl } from '../components/Attachments.tsx';
import { Card, Fact } from '../components/Facts.tsx';
import { type Money, MoneyInput } from '../components/inputs.tsx';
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
import { type ItemSummary, useItemSummaries, useReferenceList } from '../lib/queries.ts';
import { roadLabel } from './ItemsPage.tsx';

export function itemLabel(i: ItemSummary | undefined): string {
  if (!i) return 'Item';
  const name = i.displayName ?? i.productName ?? 'Unnamed item';
  const road = roadLabel(i);
  return road && !name.includes(road) ? `${name} · ${road}` : name;
}

export function OrderDetailPage() {
  const { collectionId = '', orderId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const order = useOrder(collectionId, orderId);
  const items = useItemSummaries(collectionId, { statuses: [] });
  const retailers = useReferenceList(collectionId, 'retailer', { hidden: true });
  const expenseCats = useReferenceList(collectionId, 'expense_category', { hidden: true });
  const role = useCollections(true).data?.find((c) => c.id === collectionId)?.role;
  const [dialog, setDialog] = useState<'payment' | 'delete' | null>(null);
  const [editingPayment, setEditingPayment] = useState<Payment | null>(null);

  if (order.isError) return <Text c="red">{order.error.message}</Text>;
  if (!order.data) return <Loader />;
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
  };

  const removePayment = async (paymentId: string) => {
    try {
      await refresh(
        await api<OrderView>(inCollection(collectionId, `/orders/${orderId}/payments/${paymentId}`), {
          method: 'DELETE',
        }),
      );
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not remove it.' });
    }
  };

  const lineName = (l: OrderLine) => {
    if (l.kind === 'item') return itemLabel(l.itemId ? byId.get(l.itemId) : undefined);
    const cat = expenseCats.data?.find((c) => c.id === l.expenseCategoryId)?.name;
    return l.description ?? cat ?? LINE_KIND_LABELS[l.kind];
  };
  // Show a split column only when something was split into it.
  const cols = [
    { key: 'allocShippingMinor', label: 'Shipping' },
    { key: 'allocTaxMinor', label: 'Tax' },
    { key: 'allocFeesMinor', label: 'Fees' },
    { key: 'allocDiscountMinor', label: 'Discount' },
  ] as const;
  const isSale = o.direction === 'sale';
  const shownCols = isSale ? [] : cols.filter((c) => o.lines.some((l) => l[c.key] !== 0));
  const gain = (minor: number | null) =>
    minor == null ? (
      <Text span c="dimmed" size="sm">
        Unknown
      </Text>
    ) : (
      <Text span size="sm" fw={600} c={minor < 0 ? 'red.7' : 'green.8'}>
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
        ← {isSale ? 'Sales' : 'Orders'}
      </Anchor>
      <Group justify="space-between" align="flex-start">
        <div>
          <Title order={2}>
            {isSale ? `Sale${retailer ? ` to ${retailer}` : ''}` : (retailer ?? 'Order')} · {orderDate(o.orderedOn)}
          </Title>
          <Group gap="xs" mt={4}>
            <Badge variant="light" color={ORDER_STATUS_COLORS[o.status]}>
              {ORDER_STATUS_LABELS[o.status]}
            </Badge>
            {o.orderNumber && (
              <Text size="sm" c="dimmed">
                Order #{o.orderNumber}
              </Text>
            )}
            {o.deletedAt && (
              <Badge color="red" variant="light">
                In the trash
              </Badge>
            )}
          </Group>
        </div>
        {canEdit && (
          <Group gap="xs">
            <Button component={Link} to="edit" leftSection={<IconEdit size={16} />}>
              Edit
            </Button>
            <Menu position="bottom-end">
              <Menu.Target>
                <Button variant="default" px="xs" aria-label="More actions">
                  <IconChevronDown size={16} />
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item color="red" leftSection={<IconTrash size={16} />} onClick={() => setDialog('delete')}>
                  {isSale ? 'Delete sale (items go back to Owned)' : 'Delete order'}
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
            {w.expected != null && w.actual != null && (
              <>
                {' '}
                (calculated {money(w.expected)}, entered {money(w.actual)})
              </>
            )}
          </Alert>
        ))}

      <ScrollArea>
        <Table verticalSpacing={6} miw={560}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>What</Table.Th>
              <Table.Th ta="right">Price</Table.Th>
              {shownCols.map((c) => (
                <Table.Th key={c.key} ta="right">
                  {c.label}
                </Table.Th>
              ))}
              {isSale ? (
                <>
                  <Table.Th ta="right">Cash in hand</Table.Th>
                  <Table.Th ta="right">Gain or loss</Table.Th>
                </>
              ) : (
                <>
                  <Table.Th ta="right">Cost</Table.Th>
                  {foreign && <Table.Th ta="right">In {o.baseCurrency}</Table.Th>}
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
                      {' '}
                      × {l.quantity}
                    </Text>
                  )}
                  {l.kind !== 'item' && (
                    <Badge ml="xs" size="xs" variant="light" color="gray">
                      {LINE_KIND_LABELS[l.kind]}
                    </Badge>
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
                    <Table.Td ta="right" fw={600}>
                      {money(l.costMinor)}
                    </Table.Td>
                    {foreign && <Table.Td ta="right">{formatMoney(l.costBaseMinor, o.baseCurrency)}</Table.Td>}
                  </>
                )}
              </Table.Tr>
            ))}
            {o.lines.length === 0 && (
              <Table.Tr>
                <Table.Td colSpan={3 + shownCols.length + (foreign ? 1 : 0)}>
                  <Text c="dimmed" size="sm">
                    Nothing on this order yet.
                  </Text>
                </Table.Td>
              </Table.Tr>
            )}
          </Table.Tbody>
        </Table>
      </ScrollArea>

      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        {isSale ? (
          <Card title="Totals">
            <Fact label="Sale prices" value={money(o.linesTotalMinor)} />
            {o.discountMinor !== 0 && <Fact label="Discount" value={`−${money(o.discountMinor)}`} />}
            {o.shippingMinor !== 0 && <Fact label="Shipping charged" value={money(o.shippingMinor)} />}
            {o.taxMinor !== 0 && <Fact label="Tax collected" value={`${money(o.taxMinor)} (passed on)`} />}
            <Fact label="Buyer paid" value={money(o.totalMinor)} />
            {o.feesMinor !== 0 && <Fact label="Fees" value={`−${money(o.feesMinor)}`} />}
            {o.shippingCostMinor !== 0 && <Fact label="Postage you paid" value={`−${money(o.shippingCostMinor)}`} />}
            {o.netReceivedMinor != null && <Fact label="Actually received" value={money(o.netReceivedMinor)} />}
            <Fact label="Cash in hand" value={<b>{money(o.netProceedsMinor)}</b>} />
            <Fact label="Gain or loss" value={gain(totalGain)} />
            <Fact label="Notes" value={o.notes} />
          </Card>
        ) : (
          <Card title="Totals">
            <Fact label="Items and parts" value={money(o.linesTotalMinor)} />
            {o.shippingMinor !== 0 && <Fact label="Shipping" value={money(o.shippingMinor)} />}
            {o.taxMinor !== 0 && <Fact label="Tax" value={money(o.taxMinor)} />}
            {o.feesMinor !== 0 && <Fact label="Fees" value={money(o.feesMinor)} />}
            {o.discountMinor !== 0 && <Fact label="Discount" value={`−${money(o.discountMinor)}`} />}
            <Fact label="Total" value={<b>{money(o.totalMinor)}</b>} />
            {foreign && (
              <Fact
                label={`Cost you in ${o.baseCurrency}`}
                value={
                  o.totalBaseMinor == null ? (
                    <Text span c="red" size="sm">
                      Not entered yet. Edit the order to add it.
                    </Text>
                  ) : (
                    formatMoney(o.totalBaseMinor, o.baseCurrency)
                  )
                }
              />
            )}
            <Fact label="Split extras" value={o.allocationMethod === 'by_price' ? 'By price' : 'Evenly across lines'} />
            <Fact label="Notes" value={o.notes} />
          </Card>
        )}
        <Card
          title="Payments"
          action={
            canEdit && (
              <Button
                size="xs"
                variant="light"
                leftSection={<IconPlus size={14} />}
                onClick={() => setDialog('payment')}
              >
                Payment
              </Button>
            )
          }
        >
          {o.payments.map((p) => (
            <Group key={p.id} justify="space-between" wrap="nowrap">
              <Text size="sm">
                {orderDate(p.paidOn)} · {PAYMENT_KIND_LABELS[p.kind]}
                {p.reference && (
                  <Text span c="dimmed" size="sm">
                    {' '}
                    · shop order #{p.reference}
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
              </Text>
              <Group gap={4} wrap="nowrap">
                <Text size="sm" c={p.kind === 'refund' ? 'green.8' : undefined}>
                  {p.kind === 'refund' ? '−' : ''}
                  {formatMoney(p.amountMinor, p.currency)}
                </Text>
                {canEdit && (
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="gray"
                    aria-label="Edit payment"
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
                    aria-label="Remove payment"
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
              {o.status === 'complete' || o.status === 'cancelled'
                ? 'No payments recorded; counted as paid in full.'
                : 'No payments recorded yet.'}
            </Text>
          )}
          <Group justify="space-between" mt="xs">
            <Text fw={600}>Balance due</Text>
            <Text fw={600} c={o.balanceDueMinor > 0 ? 'red.7' : undefined}>
              {o.balanceDueMinor < 0 ? `${money(-o.balanceDueMinor)} overpaid` : money(o.balanceDueMinor)}
            </Text>
          </Group>
        </Card>
      </SimpleGrid>

      <Attachments collectionId={collectionId} target="order" targetId={o.id} canEdit={canEdit} />

      <PaymentModal
        opened={dialog === 'payment' || editingPayment !== null}
        order={o}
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
      <Modal opened={dialog === 'delete'} onClose={() => setDialog(null)} title="Delete this order?">
        <Stack>
          <Text size="sm">
            It moves to the trash (Settings → Trash), where you can restore it. Its items stay, but lose this purchase
            price until you restore it.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button
              color="red"
              onClick={async () => {
                try {
                  await api(inCollection(collectionId, `/orders/${orderId}`), { method: 'DELETE' });
                  await refresh();
                  notifications.show({ message: 'Order moved to the trash' });
                  navigate('..', { relative: 'path' });
                } catch (err) {
                  notifications.show({
                    color: 'red',
                    message: err instanceof ApiError ? err.message : 'Could not delete it.',
                  });
                }
              }}
            >
              Delete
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
  const file = useOrderFiles(collectionId, orderId).data?.find((l) => l.id === linkId);
  if (!file) return null;
  return (
    <>
      {' · '}
      <Anchor href={fileUrl(collectionId, file.attachment.id)} target="_blank" size="sm">
        receipt
      </Anchor>
    </>
  );
}

/**
 * Add a payment, or edit one (`payment`): then only its shop order #, receipt, method and note
 * change; the amount stays as recorded (remove and re-add to correct it).
 */
function PaymentModal({
  opened,
  order,
  payment,
  onClose,
  onSaved,
}: {
  opened: boolean;
  order: OrderView;
  payment?: Payment | null;
  onClose: () => void;
  onSaved: (o: OrderView) => void;
}) {
  const queryClient = useQueryClient();
  const files = useOrderFiles(order.collectionId, order.id);
  const today = todayLocal();
  const firstKind: PaymentKind = order.payments.length === 0 && order.status === 'open' ? 'deposit' : 'balance';
  const [kind, setKind] = useState<PaymentKind>(firstKind);
  const [paidOn, setPaidOn] = useState(today);
  const [amount, setAmount] = useState<Money | null>(null);
  const [method, setMethod] = useState('');
  const [note, setNote] = useState('');
  const [reference, setReference] = useState('');
  const [receiptLinkId, setReceiptLinkId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (payment && loadedFor !== payment.id) {
    setLoadedFor(payment.id);
    setMethod(payment.method ?? '');
    setNote(payment.note ?? '');
    setReference(payment.reference ?? '');
    setReceiptLinkId(payment.receiptLinkId);
  }

  const reset = () => {
    setKind(firstKind);
    setPaidOn(today);
    setAmount(null);
    setMethod('');
    setNote('');
    setReference('');
    setReceiptLinkId(null);
    setLoadedFor(null);
    setError(null);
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
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Upload failed.' });
    } finally {
      setUploading(false);
    }
  };

  const save = async () => {
    if (payment) {
      setBusy(true);
      try {
        const next = await api<OrderView>(
          inCollection(order.collectionId, `/orders/${order.id}/payments/${payment.id}`),
          {
            method: 'PATCH',
            body: {
              reference: reference.trim() || null,
              receiptLinkId,
              method: method.trim() || null,
              note: note.trim() || null,
            },
          },
        );
        reset();
        onSaved(next);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not save it.');
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!amount) {
      setError('Enter the amount');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) {
      setError('Date as 2026-11-25');
      return;
    }
    setBusy(true);
    try {
      const next = await api<OrderView>(inCollection(order.collectionId, `/orders/${order.id}/payments`), {
        method: 'POST',
        body: {
          kind,
          paidOn,
          amountMinor: amount.amountMinor,
          method: method.trim() || null,
          note: note.trim() || null,
          reference: reference.trim() || null,
          receiptLinkId,
        },
      });
      reset();
      onSaved(next);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save it.');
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
      title={payment ? 'Edit payment' : 'Add a payment'}
    >
      <Stack>
        {payment && (
          <Text size="sm">
            {PAYMENT_KIND_LABELS[payment.kind]} of {formatMoney(payment.amountMinor, payment.currency)} on{' '}
            {payment.paidOn}. To change the amount, remove it and add it again.
          </Text>
        )}
        {!payment && (
          <Select
            label="Kind"
            data={PAYMENT_KINDS.map((k) => ({ value: k, label: PAYMENT_KIND_LABELS[k] }))}
            value={kind}
            allowDeselect={false}
            onChange={(v) => setKind((v ?? 'payment') as PaymentKind)}
          />
        )}
        {!payment && (
          <Group grow align="flex-start">
            <TextInput
              label="Date"
              placeholder="2026-11-25"
              value={paidOn}
              onChange={(e) => setPaidOn(e.currentTarget.value)}
            />
            <MoneyInput label="Amount" currency={order.currency} value={amount} onChange={setAmount} />
          </Group>
        )}
        {!payment && order.balanceDueMinor > 0 && kind !== 'refund' && (
          <Anchor
            size="sm"
            component="button"
            type="button"
            onClick={() => setAmount({ amountMinor: order.balanceDueMinor, currency: order.currency })}
          >
            Use the balance due ({formatMoney(order.balanceDueMinor, order.currency)})
          </Anchor>
        )}
        <TextInput
          label="Paid with"
          placeholder="Card, cash, PayPal…"
          value={method}
          onChange={(e) => setMethod(e.currentTarget.value)}
        />
        <TextInput
          label="Shop order #"
          description="If the shop billed this payment as its own order (a separate deposit order, say)"
          placeholder={order.orderNumber ?? ''}
          value={reference}
          onChange={(e) => setReference(e.currentTarget.value)}
        />
        <Group align="flex-end" wrap="nowrap">
          <Select
            label="Receipt"
            placeholder={(files.data ?? []).length ? "Pick one of this order's files" : 'No files on this order yet'}
            data={(files.data ?? []).map((l) => ({
              value: l.id,
              label: l.caption ?? l.attachment.originalFilename ?? 'File',
            }))}
            value={receiptLinkId}
            onChange={setReceiptLinkId}
            clearable
            style={{ flex: 1 }}
          />
          <FileButton onChange={uploadReceipt} accept="application/pdf,image/*">
            {(props) => (
              <Button variant="default" loading={uploading} {...props}>
                Upload
              </Button>
            )}
          </FileButton>
        </Group>
        <TextInput label="Note" value={note} onChange={(e) => setNote(e.currentTarget.value)} />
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
            {payment ? 'Save' : 'Add payment'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/**
 * A draft order made by Claude from a receipt (decided 2026-11-27): check it, attach the
 * receipt below, then approve it as arrived (items owned) or still on order (preordered),
 * or discard it (the order and its draft items go to the trash).
 */
function DraftOrderBar({ collectionId, orderId }: { collectionId: string; orderId: string }) {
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
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not do that.' });
    } finally {
      setBusy(null);
    }
  };
  const approve = (arrived: boolean) =>
    run(arrived ? 'arrived' : 'coming', () =>
      api(inCollection(collectionId, `/orders/${orderId}/approve`), { method: 'POST', body: { arrived } }),
    );
  return (
    <Alert color="grape" variant="light" title="Draft from Claude: check it before it counts">
      <Text size="sm" mb="xs">
        Claude made this from a receipt. Check the lines and amounts (Edit), attach the receipt under Receipts, then
        approve it. Until then it owes nothing and isn't in your totals; its items are drafts.
      </Text>
      <Group gap="xs">
        <Button size="xs" loading={busy === 'arrived'} onClick={() => approve(true)}>
          Approve: it has arrived
        </Button>
        <Button size="xs" variant="light" loading={busy === 'coming'} onClick={() => approve(false)}>
          Approve: still on order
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
          Discard draft
        </Button>
      </Group>
    </Alert>
  );
}
