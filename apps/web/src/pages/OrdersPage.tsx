// Orders list (roadmap 2.1): every purchase, newest first (decided 2026-11-25), with the
// balance still owed highlighted. A switch narrows it to orders that still owe money.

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
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconPlus, IconSearch } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useCollections } from '../lib/auth.ts';
import { formatMoney } from '../lib/money.ts';
import { ORDER_STATUS_COLORS, ORDER_STATUS_LABELS, orderDate, useOrderSummaries } from '../lib/orders.ts';

const PAGE_SIZE = 50;

export function OrdersPage() {
  const { collectionId = '' } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const owing = params.get('owing') === '1';
  const [search, setSearch] = useState('');
  const [q] = useDebouncedValue(search.trim().toLowerCase(), 200);
  const [page, setPage] = useState(1);
  const orders = useOrderSummaries(collectionId);
  const role = useCollections(true).data?.find((c) => c.id === collectionId)?.role;

  const rows = useMemo(() => {
    let list = (orders.data ?? []).filter((o) => o.direction === 'purchase');
    if (owing) list = list.filter((o) => o.balanceDueMinor > 0 && o.status !== 'cancelled');
    if (q) {
      list = list.filter((o) =>
        [o.retailerName, o.orderNumber, o.notes, o.orderedOn].some((v) => v?.toLowerCase().includes(q)),
      );
    }
    return list;
  }, [orders.data, owing, q]);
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
        <Title order={2}>Orders</Title>
        {role !== 'viewer' && (
          <Button component={Link} to="new" leftSection={<IconPlus size={16} />}>
            New order
          </Button>
        )}
      </Group>
      <Group>
        <TextInput
          placeholder="Search retailer, order number, notes"
          leftSection={<IconSearch size={16} />}
          value={search}
          onChange={(e) => {
            setSearch(e.currentTarget.value);
            setPage(1);
          }}
          style={{ flex: 1, minWidth: 200 }}
        />
        <Switch
          label="Only orders with a balance due"
          checked={owing}
          onChange={(e) => {
            setParams(e.currentTarget.checked ? { owing: '1' } : {}, { replace: true });
            setPage(1);
          }}
        />
      </Group>
      {owed && (
        <Text size="sm">
          Still owed on open orders: <b>{owed}</b>
        </Text>
      )}

      {orders.isPending ? (
        <Loader />
      ) : orders.isError ? (
        <Text c="red">{orders.error.message}</Text>
      ) : rows.length === 0 ? (
        <Text c="dimmed">
          {orders.data?.length
            ? 'No orders match.'
            : 'No orders yet. Prices you enter on items and imported costs show up here as orders.'}
        </Text>
      ) : (
        <>
          <ScrollArea>
            <Table striped highlightOnHover verticalSpacing={6} miw={720}>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Date</Table.Th>
                  <Table.Th>Retailer</Table.Th>
                  <Table.Th>Order #</Table.Th>
                  <Table.Th ta="right">Items</Table.Th>
                  <Table.Th ta="right">Total</Table.Th>
                  <Table.Th ta="right">Balance due</Table.Th>
                  <Table.Th>Status</Table.Th>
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
                    <Table.Td ta="right">
                      {o.itemCount}
                      {o.otherLineCount > 0 && (
                        <Text span c="dimmed" size="xs">
                          {' '}
                          +{o.otherLineCount}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
                      {formatMoney(o.totalMinor, o.currency)}
                    </Table.Td>
                    <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
                      {o.status !== 'cancelled' && o.balanceDueMinor > 0 ? (
                        <Text span fw={600} c="red.7">
                          {formatMoney(o.balanceDueMinor, o.currency)}
                        </Text>
                      ) : o.balanceDueMinor < 0 ? (
                        <Text span c="dimmed" size="sm">
                          {formatMoney(-o.balanceDueMinor, o.currency)} over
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
