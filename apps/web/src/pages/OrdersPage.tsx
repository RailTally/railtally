// Orders list (roadmap 2.1): every purchase, newest first (decided 2026-11-25), with the
// balance still owed highlighted. A switch narrows it to orders that still owe money.
// The Sales tab (2.7) lists sales with their cash in hand; sales start from "Sell".
// Click a header to sort, like the item tables (the maintainer, 2026-12-09): up, down, then back to newest first.

import {
  Anchor,
  Badge,
  Button,
  Group,
  ScrollArea,
  Stack,
  Switch,
  Table,
  Tabs,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconChevronDown, IconChevronUp, IconPlus, IconSearch, IconSelector } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { clampPage, ListPager, usePageSize } from '../components/ListPager.tsx';
import { LoadError } from '../components/LoadError.tsx';
import { Loading } from '../components/Loading.tsx';
import { useCollections } from '../lib/auth.ts';
import { formatMoney, minorDigits } from '../lib/money.ts';
import {
  ORDER_STATUS_COLORS,
  ORDER_STATUS_LABELS,
  type OrderSummary,
  orderDate,
  useOrderSummaries,
} from '../lib/orders.ts';
import { usePageTitle } from '../lib/page-title.ts';

type SortKey = 'date' | 'party' | 'number' | 'items' | 'total' | 'money' | 'status';
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * What a column sorts by. Amounts sort by the number shown (¥100 above $9.00: Codex review of
 * 41a3d73), whatever their currency; an order with no amount (a cancelled order's balance, a sale
 * with no cash figure) sorts below every amount.
 */
function sortValue(o: OrderSummary, key: SortKey, sales: boolean): string | number {
  const shown = (minor: number) => minor / 10 ** minorDigits(o.currency);
  switch (key) {
    case 'date':
      return o.orderedOn;
    case 'party':
      return o.retailerName ?? '';
    case 'number':
      return o.orderNumber ?? '';
    case 'items':
      return o.itemCount * 100_000 + o.otherLineCount;
    case 'total':
      return shown(o.totalMinor);
    case 'money':
      if (sales) return o.netProceedsMinor === null ? Number.NEGATIVE_INFINITY : shown(o.netProceedsMinor);
      // A cancelled order shows its balance only when it was overpaid ("$5.00 over": Antigravity review of 41a3d73).
      return o.status === 'cancelled' && o.balanceDueMinor >= 0 ? Number.NEGATIVE_INFINITY : shown(o.balanceDueMinor);
    case 'status':
      return ORDER_STATUS_LABELS[o.status];
  }
}

function compare(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a === b ? 0 : a < b ? -1 : 1;
  return collator.compare(String(a), String(b));
}

export function OrdersPage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('orders');
  usePageTitle(t('list.title'));
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const owing = params.get('owing') === '1';
  const sales = params.get('tab') === 'sales';
  const direction = sales ? 'sale' : 'purchase';
  const [search, setSearch] = useState('');
  const [q] = useDebouncedValue(search.trim().toLowerCase(), 200);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize();
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean } | null>(null);
  const orders = useOrderSummaries(collectionId);
  const role = useCollections(true).data?.find((c) => c.id === collectionId)?.role;

  const rows = useMemo(() => {
    let list = (orders.data ?? []).filter((o) => o.direction === direction);
    if (owing && !sales) list = list.filter((o) => o.balanceDueMinor > 0 && o.status !== 'cancelled');
    if (q) {
      list = list.filter((o) =>
        [o.retailerName, o.orderNumber, o.notes, o.orderedOn].some((v) => v?.toLowerCase().includes(q)),
      );
    }
    // Ties keep the server's order (newest first), both ways: descending flips the comparison, not
    // the list (Antigravity review of 41a3d73).
    if (!sort) return list;
    const dir = sort.desc ? -1 : 1;
    return [...list].sort((a, b) => dir * compare(sortValue(a, sort.key, sales), sortValue(b, sort.key, sales)));
  }, [orders.data, owing, q, direction, sales, sort]);
  const toggleSort = (key: SortKey) => {
    setSort((s) => (s?.key !== key ? { key, desc: false } : s.desc ? null : { key, desc: true }));
    setPage(1);
  };
  // aria-sort tells screen readers the order; with no sort chosen it's newest first (Codex review of 41a3d73).
  const ariaSort = (key: SortKey) =>
    sort
      ? sort.key === key
        ? sort.desc
          ? 'descending'
          : 'ascending'
        : undefined
      : key === 'date'
        ? 'descending'
        : undefined;
  const header = (key: SortKey, label: string, align?: 'right') => (
    <Table.Th ta={align} aria-sort={ariaSort(key)}>
      <UnstyledButton onClick={() => toggleSort(key)} aria-label={t('list.sortBy', { column: label })}>
        <Group gap={4} wrap="nowrap" justify={align === 'right' ? 'flex-end' : undefined}>
          <Text fw={600} size="sm">
            {label}
          </Text>
          {sort?.key !== key ? (
            <IconSelector size={14} opacity={0.4} />
          ) : sort.desc ? (
            <IconChevronDown size={14} />
          ) : (
            <IconChevronUp size={14} />
          )}
        </Group>
      </UnstyledButton>
    </Table.Th>
  );
  const saleTotals = useMemo(() => {
    const byCurrency = new Map<string, number>();
    for (const o of orders.data ?? []) {
      if (o.direction !== 'sale' || o.status === 'cancelled') continue;
      byCurrency.set(o.currency, (byCurrency.get(o.currency) ?? 0) + (o.netProceedsMinor ?? 0));
    }
    return [...byCurrency].map(([currency, minor]) => formatMoney(minor, currency)).join(' + ');
  }, [orders.data]);
  const owed = useMemo(() => {
    const byCurrency = new Map<string, number>();
    for (const o of orders.data ?? []) {
      if (o.direction !== 'purchase' || o.status === 'cancelled' || o.balanceDueMinor <= 0) continue;
      byCurrency.set(o.currency, (byCurrency.get(o.currency) ?? 0) + o.balanceDueMinor);
    }
    return [...byCurrency].map(([currency, minor]) => formatMoney(minor, currency)).join(' + ');
  }, [orders.data]);

  const shownPage = clampPage(page, rows.length, pageSize);
  const shown = rows.slice((shownPage - 1) * pageSize, shownPage * pageSize);

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={2}>{t('list.title')}</Title>
        {role !== 'viewer' && !sales && (
          <Button component={Link} to="new" leftSection={<IconPlus size={16} />}>
            {t('list.new')}
          </Button>
        )}
      </Group>
      <Tabs
        value={sales ? 'sales' : 'purchases'}
        onChange={(v) => {
          setParams(v === 'sales' ? { tab: 'sales' } : {}, { replace: true });
          setPage(1);
          setSort(null); // like the item tables' tabs (Antigravity review of 41a3d73)
        }}
      >
        <Tabs.List>
          <Tabs.Tab value="purchases">{t('list.purchases')}</Tabs.Tab>
          <Tabs.Tab value="sales">{t('list.sales')}</Tabs.Tab>
        </Tabs.List>
      </Tabs>
      <Group>
        <TextInput
          placeholder={t('list.search')}
          aria-label={t('list.search')}
          leftSection={<IconSearch size={16} />}
          value={search}
          onChange={(e) => {
            setSearch(e.currentTarget.value);
            setPage(1);
          }}
          style={{ flex: 1, minWidth: 200 }}
        />
        {!sales && (
          <Switch
            label={t('list.owing')}
            checked={owing}
            onChange={(e) => {
              setParams(e.currentTarget.checked ? { owing: '1' } : {}, { replace: true });
              setPage(1);
            }}
          />
        )}
      </Group>
      {sales && saleTotals && (
        <Text size="sm">
          <Trans t={t} i18nKey="list.salesCash" values={{ amount: saleTotals }} components={{ b: <b /> }} />
        </Text>
      )}
      {!sales && owed && (
        <Text size="sm">
          <Trans t={t} i18nKey="list.owed" values={{ amount: owed }} components={{ b: <b /> }} />
        </Text>
      )}

      {orders.isPending ? (
        <Loading />
      ) : orders.isError ? (
        <LoadError error={orders.error} retry={() => orders.refetch()} />
      ) : rows.length === 0 ? (
        <Text c="dimmed">{sales ? t('list.noSales') : orders.data?.length ? t('list.noMatch') : t('list.none')}</Text>
      ) : (
        <>
          <ScrollArea>
            <Table striped highlightOnHover verticalSpacing={6} miw={720}>
              <Table.Thead>
                <Table.Tr>
                  {header('date', t('list.date'))}
                  {header('party', sales ? t('list.soldTo') : t('list.retailer'))}
                  {header('number', t('list.orderNumber'))}
                  {header('items', t('list.items'), 'right')}
                  {header('total', sales ? t('list.buyerPaid') : t('list.total'), 'right')}
                  {header('money', sales ? t('list.cash') : t('list.balance'), 'right')}
                  {header('status', t('list.status'))}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {shown.map((o) => (
                  <Table.Tr key={o.id} style={{ cursor: 'pointer' }} onClick={() => navigate(o.id)}>
                    <Table.Td style={{ whiteSpace: 'nowrap' }}>
                      <Anchor component={Link} to={o.id} onClick={(e) => e.stopPropagation()}>
                        {orderDate(o.orderedOn)}
                      </Anchor>
                    </Table.Td>
                    <Table.Td>{o.retailerName ?? <Text c="dimmed">—</Text>}</Table.Td>
                    <Table.Td>{o.orderNumber}</Table.Td>
                    {/* Items, then lines that aren't items (parts, expenses): "2 + 1 other", or
                        "1 other" on an order with no items (once read "0 +1"). */}
                    <Table.Td ta="right" title={o.otherLineCount > 0 ? t('list.otherHint') : undefined}>
                      {(o.itemCount > 0 || o.otherLineCount === 0) && o.itemCount}
                      {o.otherLineCount > 0 && (
                        <Text span c="dimmed" size={o.itemCount > 0 ? 'xs' : 'sm'}>
                          {o.itemCount > 0 && ' + '}
                          {t('list.other', { count: o.otherLineCount })}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
                      {formatMoney(o.totalMinor, o.currency)}
                    </Table.Td>
                    <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
                      {sales ? (
                        <Text span fw={500}>
                          {formatMoney(o.netProceedsMinor, o.currency)}
                        </Text>
                      ) : o.status !== 'cancelled' && o.balanceDueMinor > 0 ? (
                        <Text span fw={600} c="red">
                          {formatMoney(o.balanceDueMinor, o.currency)}
                        </Text>
                      ) : o.balanceDueMinor < 0 ? (
                        <Text span c="dimmed" size="sm">
                          {t('list.over', { amount: formatMoney(-o.balanceDueMinor, o.currency) })}
                        </Text>
                      ) : (
                        <Text span c="dimmed">
                          —
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Badge variant="light" color={ORDER_STATUS_COLORS[o.status]}>
                        {ORDER_STATUS_LABELS[o.status]}
                      </Badge>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </ScrollArea>
          <ListPager
            total={rows.length}
            page={shownPage}
            pageSize={pageSize}
            onPage={setPage}
            onPageSize={setPageSize}
          />
        </>
      )}
    </Stack>
  );
}
