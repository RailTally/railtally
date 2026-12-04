// Orders list (roadmap 2.1): every purchase, newest first (decided 2026-11-25), with the
// balance still owed highlighted. A switch narrows it to orders that still owe money.
// The Sales tab (2.7) lists sales with their cash in hand; sales start from "Sell".

import {
  Anchor,
  Badge,
  Button,
  Group,
  Loader,
  Pagination,
  ScrollArea,
  Stack,
  Switch,
  Table,
  Tabs,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconPlus, IconSearch } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useCollections } from '../lib/auth.ts';
import { formatMoney } from '../lib/money.ts';
import { ORDER_STATUS_COLORS, ORDER_STATUS_LABELS, orderDate, useOrderSummaries } from '../lib/orders.ts';

const PAGE_SIZE = 50;

export function OrdersPage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('orders');
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const owing = params.get('owing') === '1';
  const sales = params.get('tab') === 'sales';
  const direction = sales ? 'sale' : 'purchase';
  const [search, setSearch] = useState('');
  const [q] = useDebouncedValue(search.trim().toLowerCase(), 200);
  const [page, setPage] = useState(1);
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
    return list;
  }, [orders.data, owing, q, direction, sales]);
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

  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const shown = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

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
        <Loader />
      ) : orders.isError ? (
        <Text c="red">{orders.error.message}</Text>
      ) : rows.length === 0 ? (
        <Text c="dimmed">{sales ? t('list.noSales') : orders.data?.length ? t('list.noMatch') : t('list.none')}</Text>
      ) : (
        <>
          <ScrollArea>
            <Table striped highlightOnHover verticalSpacing={6} miw={720}>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t('list.date')}</Table.Th>
                  <Table.Th>{sales ? t('list.soldTo') : t('list.retailer')}</Table.Th>
                  <Table.Th>{t('list.orderNumber')}</Table.Th>
                  <Table.Th ta="right">{t('list.items')}</Table.Th>
                  <Table.Th ta="right">{sales ? t('list.buyerPaid') : t('list.total')}</Table.Th>
                  <Table.Th ta="right">{sales ? t('list.cash') : t('list.balance')}</Table.Th>
                  <Table.Th>{t('list.status')}</Table.Th>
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
                        <Text span fw={600} c="red.7">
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
          {pages > 1 && <Pagination value={page} onChange={setPage} total={pages} />}
        </>
      )}
    </Stack>
  );
}
