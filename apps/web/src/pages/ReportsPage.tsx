// Reports (roadmap 2.12, decided 2026-11-26): one page, three tabs. Duplicate road numbers,
// underweight cars (NMRA RP-20.1) and the wheelset planner; every row links to the item.
// Spending (2026-12-04): what the hobby cost per year, from core spendingReport.

import { Anchor, Badge, Paper, Select, Stack, Table, Tabs, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { LoadError } from '../components/LoadError.tsx';
import { Loading } from '../components/Loading.tsx';
import { api, inCollection } from '../lib/api.ts';
import { formatMoney } from '../lib/money.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { useUnits } from '../lib/units.ts';

interface ReportItem {
  itemId: string;
  name: string;
  road: string | null;
  roadNumber: string | null;
}
interface DuplicateGroup {
  label: string;
  items: ReportItem[];
}
interface WeightRow extends ReportItem {
  scale: string;
  lengthIn: number;
  weightOz: number;
  recommendedOz: number;
  shortOz: number;
  lengthMm: number;
  weightG: number;
  recommendedG: number;
  shortG: number;
}
interface WeightReport {
  underweight: WeightRow[];
  ok: number;
  notWeighed: number;
  otherScale: number;
}
interface WheelsetGroup {
  wheelDiameterIn: number | null;
  axleLength: string | null;
  cars: number;
  wheelsets: number;
  assumedAxles: number;
  items: ReportItem[];
}

interface SpendingPeriod {
  year: number | null;
  itemsMinor: number;
  partsMinor: number;
  expensesMinor: number;
  workMinor: number;
  serviceMinor: number;
  otherMinor: number;
  spentMinor: number;
  stillOwedMinor: number;
  salesMinor: number;
  expenseCategories: { categoryId: string | null; name: string | null; amountMinor: number }[];
}
interface SpendingReport {
  baseCurrency: string;
  years: SpendingPeriod[];
  allTime: SpendingPeriod;
  leftOut: number;
}

export function ReportsPage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('reports');
  usePageTitle(t('title'));
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'duplicates';
  const link = (id: string) => `/c/${collectionId}/items/${id}`;
  const road = (i: ReportItem) => [i.road, i.roadNumber].filter(Boolean).join(' ');

  return (
    <Stack gap="md" pb="xl">
      <Title order={2}>{t('title')}</Title>
      <Tabs value={tab} onChange={(v) => v && setParams({ tab: v }, { replace: true })}>
        <Tabs.List>
          <Tabs.Tab value="duplicates">{t('tab.duplicates')}</Tabs.Tab>
          <Tabs.Tab value="weights">{t('tab.weights')}</Tabs.Tab>
          <Tabs.Tab value="wheelsets">{t('tab.wheelsets')}</Tabs.Tab>
          <Tabs.Tab value="spending">{t('tab.spending')}</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="duplicates" pt="md">
          {tab === 'duplicates' && <Duplicates collectionId={collectionId} link={link} />}
        </Tabs.Panel>
        <Tabs.Panel value="weights" pt="md">
          {tab === 'weights' && <Weights collectionId={collectionId} link={link} road={road} />}
        </Tabs.Panel>
        <Tabs.Panel value="wheelsets" pt="md">
          {tab === 'wheelsets' && <Wheelsets collectionId={collectionId} link={link} road={road} />}
        </Tabs.Panel>
        <Tabs.Panel value="spending" pt="md">
          {tab === 'spending' && <Spending collectionId={collectionId} />}
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
}

function Duplicates({ collectionId, link }: { collectionId: string; link: (id: string) => string }) {
  const { t } = useTranslation('reports');
  const q = useQuery({
    queryKey: [collectionId, 'reports', 'duplicates'],
    queryFn: () => api<{ groups: DuplicateGroup[] }>(inCollection(collectionId, '/reports/duplicates')),
  });
  if (!q.data && q.error) return <LoadError error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        {t('duplicates.intro')}
      </Text>
      {q.data.groups.length === 0 ? (
        <Text size="sm">{t('duplicates.none')}</Text>
      ) : (
        q.data.groups.map((g) => (
          <Paper key={g.label} withBorder p="sm" radius="md">
            <Text fw={600} size="sm" mb={4}>
              {g.label}{' '}
              <Badge size="sm" variant="light" color="brass">
                {t('duplicates.items', { count: g.items.length })}
              </Badge>
            </Text>
            <Stack gap={2}>
              {g.items.map((i) => (
                <Anchor key={i.itemId} component={Link} to={link(i.itemId)} size="sm">
                  {i.name}
                </Anchor>
              ))}
            </Stack>
          </Paper>
        ))
      )}
    </Stack>
  );
}

function Weights({
  collectionId,
  link,
  road,
}: {
  collectionId: string;
  link: (id: string) => string;
  road: (i: ReportItem) => string;
}) {
  const q = useQuery({
    queryKey: [collectionId, 'reports', 'weights'],
    queryFn: () => api<WeightReport>(inCollection(collectionId, '/reports/weights')),
  });
  const units = useUnits(collectionId);
  const { t } = useTranslation('reports');
  if (!q.data && q.error) return <LoadError error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const r = q.data;
  const metric = units.system === 'metric';
  // Core gives both; each is rounded from the exact value, so 20 g never shows as 20.1 g.
  const len = (w: WeightRow) => (metric ? String(w.lengthMm) : w.lengthIn.toFixed(2));
  const wt = (oz: number, g: number) => (metric ? g.toFixed(1) : oz.toFixed(2));
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        {t('weights.intro')}
        {metric ? t('weights.metric') : ''}
        {r.otherScale
          ? t('weights.countsOther', { ok: r.ok, notWeighed: r.notWeighed, other: r.otherScale })
          : t('weights.counts', { ok: r.ok, notWeighed: r.notWeighed })}
      </Text>
      {r.underweight.length === 0 ? (
        <Text size="sm">{t('weights.none')}</Text>
      ) : (
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('weights.car')}</Table.Th>
              <Table.Th>{t('weights.scale')}</Table.Th>
              <Table.Th ta="right">{t('weights.length', { unit: units.modelLength.label })}</Table.Th>
              <Table.Th ta="right">{t('weights.weight', { unit: units.weight.label })}</Table.Th>
              <Table.Th ta="right">{t('weights.recommended')}</Table.Th>
              <Table.Th ta="right">{t('weights.add')}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {r.underweight.map((w) => (
              <Table.Tr key={w.itemId}>
                <Table.Td>
                  <Anchor component={Link} to={link(w.itemId)} size="sm">
                    {w.name}
                  </Anchor>
                  <Text size="xs" c="dimmed">
                    {road(w)}
                  </Text>
                </Table.Td>
                <Table.Td>{w.scale}</Table.Td>
                <Table.Td ta="right">{len(w)}</Table.Td>
                <Table.Td ta="right">{wt(w.weightOz, w.weightG)}</Table.Td>
                <Table.Td ta="right">{wt(w.recommendedOz, w.recommendedG)}</Table.Td>
                <Table.Td ta="right" fw={600}>
                  {wt(w.shortOz, w.shortG)}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  );
}

function Wheelsets({
  collectionId,
  link,
  road,
}: {
  collectionId: string;
  link: (id: string) => string;
  road: (i: ReportItem) => string;
}) {
  const q = useQuery({
    queryKey: [collectionId, 'reports', 'wheelsets'],
    queryFn: () =>
      api<{ groups: WheelsetGroup[]; unknownWheels: number }>(inCollection(collectionId, '/reports/wheelsets')),
  });
  const { t } = useTranslation('reports');
  if (!q.data && q.error) return <LoadError error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const { groups, unknownWheels } = q.data;
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        {t('wheelsets.intro')}
        {unknownWheels ? t('wheelsets.unknown', { count: unknownWheels }) : ''}
      </Text>
      {groups.length === 0 ? (
        <Text size="sm">{t('wheelsets.none')}</Text>
      ) : (
        groups.map((g) => (
          <Paper key={`${g.wheelDiameterIn}-${g.axleLength}`} withBorder p="sm" radius="md">
            <Text fw={600} size="sm">
              {t('wheelsets.group', {
                count: g.wheelsets,
                size: g.wheelDiameterIn ? `${g.wheelDiameterIn}"` : t('wheelsets.unknownSize'),
                axle: g.axleLength ? t('wheelsets.axle', { length: g.axleLength }) : t('wheelsets.noAxle'),
              })}
            </Text>
            <Text size="xs" c="dimmed" mb={4}>
              {t('wheelsets.cars', { count: g.cars })}
              {g.assumedAxles ? t('wheelsets.assumed', { count: g.assumedAxles }) : ''}
            </Text>
            <Stack gap={2}>
              {g.items.map((i) => (
                <Anchor key={i.itemId} component={Link} to={link(i.itemId)} size="sm">
                  {i.name}
                  {road(i) ? ` · ${road(i)}` : ''}
                </Anchor>
              ))}
            </Stack>
          </Paper>
        ))
      )}
    </Stack>
  );
}

type SpendingColumn = 'itemsMinor' | 'partsMinor' | 'expensesMinor' | 'workMinor' | 'serviceMinor' | 'otherMinor';
const SPENDING_COLUMNS: SpendingColumn[] = [
  'itemsMinor',
  'partsMinor',
  'expensesMinor',
  'workMinor',
  'serviceMinor',
  'otherMinor',
];

function Spending({ collectionId }: { collectionId: string }) {
  const { t } = useTranslation('reports');
  const [catYear, setCatYear] = useState('all');
  const q = useQuery({
    queryKey: [collectionId, 'reports', 'spending'],
    queryFn: () => api<SpendingReport>(inCollection(collectionId, '/reports/spending')),
  });
  if (!q.data && q.error) return <LoadError error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const r = q.data;
  const money = (minor: number) => formatMoney(minor, r.baseCurrency);
  const all = r.allTime;
  // Columns with nothing in them (no parts bought, no paid work) stay hidden.
  const columns = SPENDING_COLUMNS.filter((k) => k === 'itemsMinor' || all[k] !== 0);
  const showSales = all.salesMinor !== 0;
  const yearLabel = (p: SpendingPeriod) => (p.year === null ? t('spending.noDate') : String(p.year));
  const row = (p: SpendingPeriod, label: string, bold = false) => (
    <Table.Tr key={label} fw={bold ? 700 : undefined}>
      <Table.Td>
        <Anchor
          component={Link}
          to={`/c/${collectionId}/reports/spending/${p === all ? 'all' : (p.year ?? 'none')}`}
          size="sm"
          fw="inherit"
          aria-label={`${t('spending.showList')}: ${label}`}
        >
          {label}
        </Anchor>
      </Table.Td>
      {columns.map((k) => (
        <Table.Td key={k} ta="right">
          {p[k] ? money(p[k]) : '—'}
        </Table.Td>
      ))}
      <Table.Td ta="right" fw={700}>
        {money(p.spentMinor)}
      </Table.Td>
      {showSales && (
        <>
          <Table.Td ta="right">{p.salesMinor ? money(p.salesMinor) : '—'}</Table.Td>
          <Table.Td ta="right">{money(p.spentMinor - p.salesMinor)}</Table.Td>
        </>
      )}
    </Table.Tr>
  );
  const catPeriod = catYear === 'all' ? all : r.years.find((p) => String(p.year ?? 'none') === catYear);
  const catYears = r.years.filter((p) => p.expensesMinor !== 0);

  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        {t('spending.intro')}
      </Text>
      {r.years.length === 0 ? (
        <Text size="sm">{t('spending.none')}</Text>
      ) : (
        <Table.ScrollContainer minWidth={640}>
          <Table striped verticalSpacing={6}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('spending.year')}</Table.Th>
                {columns.map((k) => (
                  <Table.Th key={k} ta="right">
                    {t(`spending.col.${k}`)}
                  </Table.Th>
                ))}
                <Table.Th ta="right">{t('spending.col.spentMinor')}</Table.Th>
                {showSales && (
                  <>
                    <Table.Th ta="right">{t('spending.col.salesMinor')}</Table.Th>
                    <Table.Th ta="right">{t('spending.col.net')}</Table.Th>
                  </>
                )}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {r.years.map((p) => row(p, yearLabel(p)))}
              {r.years.length > 1 && row(all, t('spending.allTime'), true)}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      {columns.length > 1 && r.years.length > 0 && (
        <Text size="sm" c="dimmed">
          {t('spending.adds', {
            parts: columns.map((k) => `${t(`spending.col.${k}`)} ${money(all[k])}`).join(' + '),
            spent: money(all.spentMinor),
          })}
        </Text>
      )}
      {all.stillOwedMinor > 0 && (
        <>
          <Text size="sm" c="dimmed">
            {t('spending.stillOwed', { amount: money(all.stillOwedMinor) })}
          </Text>
          <Text size="sm" c="dimmed">
            {t('spending.paidSoFar', { amount: money(all.spentMinor - all.stillOwedMinor) })}
          </Text>
        </>
      )}
      {r.leftOut > 0 && (
        <Text size="sm" c="orange">
          {t('spending.leftOut', { count: r.leftOut, currency: r.baseCurrency })}
        </Text>
      )}
      {all.expensesMinor !== 0 && (
        <Paper withBorder p="sm" radius="md" maw={480}>
          <Stack gap="xs">
            <Title order={5}>{t('spending.byCategory')}</Title>
            <Select
              aria-label={t('spending.year')}
              data={[
                { value: 'all', label: t('spending.allYears') },
                ...catYears.map((p) => ({ value: String(p.year ?? 'none'), label: yearLabel(p) })),
              ]}
              value={catYear}
              onChange={(v) => setCatYear(v ?? 'all')}
              allowDeselect={false}
              w={180}
            />
            <Table verticalSpacing={4}>
              <Table.Tbody>
                {(catPeriod?.expenseCategories ?? []).map((c) => (
                  <Table.Tr key={c.categoryId ?? 'none'}>
                    <Table.Td>{c.name ?? t('spending.noCategory')}</Table.Td>
                    <Table.Td ta="right">{money(c.amountMinor)}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
