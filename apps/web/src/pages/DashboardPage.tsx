// The collection's home page (roadmap 2.11, decided 2026-11-26): what the collection is
// worth by category, preorders still to come with what is owed, and recent activity.

import { Alert, Anchor, Badge, Button, Group, Paper, SimpleGrid, Stack, Table, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { LoadError } from '../components/LoadError.tsx';
import { Loading } from '../components/Loading.tsx';
import { ServiceDueCard } from '../components/ServiceDueCard.tsx';
import { ShowPrepCard } from '../components/ShowPrepCard.tsx';
import i18n from '../i18n/index.ts';
import { api, inCollection } from '../lib/api.ts';
import { fuzzyDateLabel } from '../lib/items.ts';
import { CATEGORY_PLURALS, STATUS_LABELS } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { usePageTitle } from '../lib/page-title.ts';
import type { Category, Status } from '../lib/queries.ts';

interface ValueRow {
  category: Category;
  items: number;
  costMinor: number;
  valueMinor: number;
  valued: number;
  atCost: number;
  none: number;
}
interface Dashboard {
  currency: string;
  drafts: { items: number; fromClaude: number; orders: number };
  value: { rows: ValueRow[]; total: Omit<ValueRow, 'category'> };
  preorders: {
    late: number;
    due: number;
    count: number;
    owedMinor: number;
    owedUnconverted: number;
    next: {
      itemId: string;
      name: string;
      roadName: string | null;
      roadNumber: string | null;
      etaOn: string | null;
      etaPrecision: 'day' | 'month' | 'year' | null;
      slipCount: number;
      orderId: string | null;
      retailerName: string | null;
      orderBalanceDueMinor: number;
      orderCurrency: string | null;
      timing: 'upcoming' | 'due' | 'late' | null;
      suggestion: { label: string; sourceUrl: string | null } | null;
    }[];
  };
  activity: { itemId: string; name: string; occurredAt: number; fromStatus: Status | null; toStatus: Status | null }[];
}

/** "Added as owned", "Arrived", "Sold"… in plain words. */
function what(from: Status | null, to: Status | null): string {
  if (!from) return to ? i18n.t(`dashboard:addedAs.${to}`) : i18n.t('dashboard:added');
  if (from === 'preordered' && to === 'owned') return i18n.t('dashboard:arrived');
  if (to === 'sold') return i18n.t('dashboard:sold');
  if (from === 'sold' && to === 'owned') return i18n.t('dashboard:backFromSale');
  return i18n.t('dashboard:change', { from: STATUS_LABELS[from], to: to ? STATUS_LABELS[to] : '?' });
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
        {label}
      </Text>
      <Text fz={26} fw={700} lh={1.2}>
        {value}
      </Text>
      {hint && (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      )}
    </Paper>
  );
}

export function DashboardPage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('dashboard');
  usePageTitle(t('title'));
  const d = useQuery({
    queryKey: [collectionId, 'dashboard'],
    queryFn: () => api<Dashboard>(inCollection(collectionId, '/dashboard')),
  });
  // The show card reads this device's offline copy, so it shows even when the server can't be reached.
  if (d.isError || !d.data) {
    return (
      <Stack gap="md" pb="xl">
        <Title order={2}>{t('title')}</Title>
        <ShowPrepCard collectionId={collectionId} />
        {d.isError ? <LoadError error={d.error} retry={() => d.refetch()} /> : <Loading />}
      </Stack>
    );
  }
  const { currency, value, preorders, activity, drafts } = d.data;
  const m = (minor: number) => formatMoney(minor, currency);
  const item = (id: string) => `/c/${collectionId}/items/${id}`;

  return (
    <Stack gap="md" pb="xl">
      <Title order={2}>{t('title')}</Title>
      <SimpleGrid cols={{ base: 1, sm: 3 }}>
        <Stat
          label={t('value')}
          value={m(value.total.valueMinor)}
          hint={t('valueHint', { items: value.total.items, valued: value.total.valued, atCost: value.total.atCost })}
        />
        <Stat label={t('paid')} value={m(value.total.costMinor)} hint={t('paidHint')} />
        <Stat
          label={t('owed')}
          value={m(preorders.owedMinor)}
          hint={
            preorders.owedUnconverted
              ? t('owedUnconverted', { count: preorders.owedUnconverted })
              : t('preorders', { count: preorders.count })
          }
        />
      </SimpleGrid>

      {(drafts.items > 0 || drafts.orders > 0) && (
        <Alert color="grape" variant="light" title={t('draftsTitle')}>
          <Group justify="space-between" gap="xs">
            <Text size="sm">
              {[
                drafts.items > 0 &&
                  t('draftItems', { count: drafts.items }) +
                    (drafts.fromClaude ? t('fromClaude', { count: drafts.fromClaude }) : ''),
                drafts.orders > 0 && t('draftOrders', { count: drafts.orders }),
              ]
                .filter(Boolean)
                .join(' · ')}
              . {t('draftsNote')}
            </Text>
            <Group gap="xs">
              {drafts.orders > 0 && (
                <Button size="xs" variant="light" color="grape" component={Link} to={`/c/${collectionId}/orders`}>
                  {t('draftOrdersButton')}
                </Button>
              )}
              {drafts.items > 0 && (
                <Button
                  size="xs"
                  variant="light"
                  color="grape"
                  component={Link}
                  to={`/c/${collectionId}/items?view=draft`}
                >
                  {t('draftItemsButton')}
                </Button>
              )}
            </Group>
          </Group>
        </Alert>
      )}

      <ShowPrepCard collectionId={collectionId} />

      <Paper withBorder p="md" radius="md">
        <Group justify="space-between" mb="xs">
          <Title order={5}>{t('byCategory')}</Title>
          <Anchor component={Link} to={`/c/${collectionId}/insurance`} size="sm">
            {t('insurance')}
          </Anchor>
        </Group>
        {value.rows.length === 0 ? (
          <Text size="sm" c="dimmed">
            {t('noOwned')}
          </Text>
        ) : (
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('category')}</Table.Th>
                <Table.Th ta="right">{t('items')}</Table.Th>
                <Table.Th ta="right">{t('paidCol')}</Table.Th>
                <Table.Th ta="right">{t('valueCol')}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {value.rows.map((r) => (
                <Table.Tr key={r.category}>
                  <Table.Td>{CATEGORY_PLURALS[r.category]}</Table.Td>
                  <Table.Td ta="right">{r.items}</Table.Td>
                  <Table.Td ta="right">{m(r.costMinor)}</Table.Td>
                  <Table.Td ta="right">{m(r.valueMinor)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
        <Text size="xs" c="dimmed" mt="xs">
          {t('valueNote')}
        </Text>
      </Paper>

      <ServiceDueCard collectionId={collectionId} />

      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Paper withBorder p="md" radius="md">
          <Group justify="space-between" mb="xs">
            <div>
              <Title order={5}>{t('comingUp')}</Title>
              {(preorders.late > 0 || preorders.due > 0) && (
                // Same colours as the list: past due red, due now orange (decided 2026-11-27).
                <Text size="xs" fw={600}>
                  {preorders.late > 0 && (
                    <Text span inherit c="red">
                      {t('pastDue', { count: preorders.late })}
                    </Text>
                  )}
                  {preorders.late > 0 && preorders.due > 0 && (
                    <Text span inherit c="dimmed">
                      {' · '}
                    </Text>
                  )}
                  {preorders.due > 0 && (
                    <Text span inherit c="orange">
                      {t('dueNow', { count: preorders.due })}
                    </Text>
                  )}
                </Text>
              )}
            </div>
            <Anchor component={Link} to={`/c/${collectionId}/items?view=preordered`} size="sm">
              {t('allPreorders')}
            </Anchor>
          </Group>
          {preorders.next.length === 0 ? (
            <Text size="sm" c="dimmed">
              {t('noPreorders')}
            </Text>
          ) : (
            <Stack gap={8}>
              {preorders.next.map((p) => (
                <Group key={p.itemId} justify="space-between" wrap="nowrap" align="flex-start">
                  <div style={{ minWidth: 0 }}>
                    <Anchor component={Link} to={item(p.itemId)} size="sm" fw={500} lineClamp={1}>
                      {p.name}
                    </Anchor>
                    <Text size="xs" c="dimmed" lineClamp={1}>
                      {[p.roadName && `${p.roadName} ${p.roadNumber ?? ''}`.trim(), p.retailerName]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <Text
                      size="sm"
                      c={p.timing === 'late' ? 'red' : p.timing === 'due' ? 'orange' : undefined}
                      fw={p.timing === 'late' || p.timing === 'due' ? 600 : undefined}
                    >
                      {p.etaOn ? fuzzyDateLabel(p.etaOn, p.etaPrecision ?? 'month') : t('noDate')}
                      {p.timing === 'late' ? t('late') : p.timing === 'due' ? t('due') : ''}
                    </Text>
                    {p.suggestion && (
                      <Badge size="xs" variant="light" color="grape">
                        {t('claude', { label: p.suggestion.label })}
                      </Badge>
                    )}
                    {p.slipCount > 0 && (
                      <Badge size="xs" variant="light" color="brass">
                        {t('pushedBack', { count: p.slipCount })}
                      </Badge>
                    )}
                  </div>
                </Group>
              ))}
            </Stack>
          )}
        </Paper>

        <Paper withBorder p="md" radius="md">
          <Title order={5} mb="xs">
            {t('recent')}
          </Title>
          {activity.length === 0 ? (
            <Text size="sm" c="dimmed">
              {t('nothing')}
            </Text>
          ) : (
            <Stack gap={8}>
              {activity.map((a) => (
                <Group key={`${a.itemId}-${a.occurredAt}`} justify="space-between" wrap="nowrap">
                  <div style={{ minWidth: 0 }}>
                    <Anchor component={Link} to={item(a.itemId)} size="sm" lineClamp={1}>
                      {a.name}
                    </Anchor>
                    <Text size="xs" c="dimmed">
                      {what(a.fromStatus, a.toStatus)}
                    </Text>
                  </div>
                  <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                    {new Date(a.occurredAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}
                  </Text>
                </Group>
              ))}
            </Stack>
          )}
        </Paper>
      </SimpleGrid>
    </Stack>
  );
}
