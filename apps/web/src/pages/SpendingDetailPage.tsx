// What is behind one row of Reports → Spending (2026-12-19): every order line, item price and
// piece of paid work in a year, "date not known" or all time, so the figures can be checked.
// Items link to their page (read-only members can't edit); undated ones say which date to fill in.

import { Anchor, Badge, Stack, Table, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { fuzzyDateText, useDateOrder } from '../components/inputs.tsx';
import { LoadError } from '../components/LoadError.tsx';
import { Loading } from '../components/Loading.tsx';
import { api, inCollection } from '../lib/api.ts';
import { formatMoney } from '../lib/money.ts';
import { usePageTitle } from '../lib/page-title.ts';

interface SpendingDetailRow {
  origin: 'order' | 'item' | 'work' | 'service';
  kind: 'item' | 'parts' | 'expense' | 'other' | 'work' | 'service';
  date: string | null;
  datePrecision: 'day' | 'month' | 'quarter' | 'year';
  amountMinor: number;
  itemId: string | null;
  itemName: string | null;
  orderId: string | null;
  orderLabel: string | null;
  description: string | null;
  expenseCategory: string | null;
}
interface SpendingDetail {
  baseCurrency: string;
  year: number | null;
  all: boolean;
  rows: SpendingDetailRow[];
  totalMinor: number;
}

export function SpendingDetailPage() {
  const { collectionId = '', year = 'all' } = useParams();
  const { t } = useTranslation('reports');
  const order = useDateOrder();
  const title = year === 'all' ? t('spending.allTime') : year === 'none' ? t('spending.noDate') : year;
  usePageTitle(t('spending.detail.title', { period: title }));
  const q = useQuery({
    queryKey: [collectionId, 'reports', 'spending', year],
    queryFn: () => api<SpendingDetail>(inCollection(collectionId, `/reports/spending/${encodeURIComponent(year)}`)),
  });
  const back = (
    <Anchor component={Link} to={`/c/${collectionId}/reports?tab=spending`} size="sm">
      {t('spending.detail.back')}
    </Anchor>
  );
  if (!q.data && q.error)
    return (
      <Stack gap="sm">
        {back}
        <LoadError error={q.error} retry={() => q.refetch()} />
      </Stack>
    );
  if (!q.data) return <Loading />;
  const r = q.data;
  const money = (minor: number) => formatMoney(minor, r.baseCurrency);
  const undated = year === 'none';
  return (
    <Stack gap="sm" pb="xl">
      {back}
      <Title order={2}>{t('spending.detail.title', { period: title })}</Title>
      <Text size="sm" c="dimmed">
        {t(undated ? 'spending.detail.introNoDate' : 'spending.detail.intro')}
      </Text>
      {r.rows.length === 0 ? (
        <Text size="sm">{t('spending.detail.none')}</Text>
      ) : (
        <Table.ScrollContainer minWidth={640}>
          <Table striped verticalSpacing={6}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('spending.detail.date')}</Table.Th>
                <Table.Th>{t('spending.detail.what')}</Table.Th>
                <Table.Th>{t('spending.detail.from')}</Table.Th>
                <Table.Th ta="right">{t('spending.detail.amount')}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {r.rows.map((row, i) => (
                // The rows have no id of their own; the list never reorders while it is on screen.
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                <Table.Tr key={i}>
                  <Table.Td>
                    {row.date ? fuzzyDateText({ on: row.date, precision: row.datePrecision }, order) : '—'}
                  </Table.Td>
                  <Table.Td>
                    {row.itemId ? (
                      <Anchor component={Link} to={`/c/${collectionId}/items/${row.itemId}`} size="sm">
                        {row.itemName}
                      </Anchor>
                    ) : (
                      <Text size="sm" span>
                        {row.description ?? t(`spending.detail.kind.${row.kind}`)}
                      </Text>
                    )}
                    {row.kind !== 'item' && (row.expenseCategory || row.description) && (
                      <Badge ml={6} size="sm" variant="light" color="brass">
                        {row.expenseCategory ?? t(`spending.detail.kind.${row.kind}`)}
                      </Badge>
                    )}
                    {(row.origin === 'work' || row.origin === 'service') && row.description && (
                      <Text size="xs" c="dimmed">
                        {row.description}
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td>
                    {row.orderId ? (
                      <Anchor component={Link} to={`/c/${collectionId}/orders/${row.orderId}`} size="sm">
                        {row.orderLabel ?? t('spending.detail.order')}
                      </Anchor>
                    ) : (
                      <Text size="sm" span>
                        {t(`spending.detail.origin.${row.origin}`)}
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td ta="right">{money(row.amountMinor)}</Table.Td>
                </Table.Tr>
              ))}
              <Table.Tr fw={700}>
                <Table.Td colSpan={3}>{t('spending.detail.total', { count: r.rows.length })}</Table.Td>
                <Table.Td ta="right">{money(r.totalMinor)}</Table.Td>
              </Table.Tr>
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Stack>
  );
}
