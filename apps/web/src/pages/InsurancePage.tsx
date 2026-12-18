// Insurance report (roadmap 2.10, decided 2026-11-26): pick which value to report
// (replacement, actual cash or both), optionally add preorders or narrow to one category or
// location, see the totals, then download the package (ZIP: PDF + CSV + photos + receipts)
// or the PDF or CSV alone. Items without a valuation use what they cost, marked as such.
// With spend tracking on, other costs (expense lines: benchwork, paint, supplies…) are added
// at what they cost, unless switched off (2026-12-18).

import {
  Alert,
  Anchor,
  Button,
  Group,
  Paper,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { IconDownload, IconFileTypeCsv, IconFileTypePdf, IconInfoCircle } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { ReferenceSelect } from '../components/ReferenceSelect.tsx';
import { labelMap } from '../i18n/index.ts';
import { api, inCollection } from '../lib/api.ts';
import { CATEGORY_PLURALS, categoryOptions } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { useSettings } from '../lib/queries.ts';

type Values = 'replacement' | 'actual_cash' | 'both';
type Kind = 'replacement' | 'actual_cash';

interface KindTotals {
  totalMinor: number;
  valued: number;
  atCost: number;
  none: number;
}
interface Totals {
  items: number;
  byKind: Partial<Record<Kind, KindTotals>>;
}
interface Summary {
  currency: string;
  kinds: Kind[];
  totals: Totals;
  byCategory: Record<string, Totals>;
  otherCosts: { included: boolean; count: number; totalMinor: number; leftOut: number };
  grandTotalMinor: Partial<Record<Kind, number>>;
  photos: number;
  receipts: number;
}

const KIND_LABELS: Record<Kind, string> = labelMap('insurance:kind', ['replacement', 'actual_cash']);
const CATEGORY_LABELS: Record<string, string> = CATEGORY_PLURALS;

export function InsurancePage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('insurance');
  usePageTitle(t('title'));
  const [values, setValues] = useState<Values>('replacement');
  const [preordered, setPreordered] = useState(false);
  const [category, setCategory] = useState<string | null>(null);
  const [locationId, setLocationId] = useState<string | null>(null);
  const [otherCosts, setOtherCosts] = useState(true);
  const settings = useSettings(collectionId);
  const spendOn = settings.data?.settings['spend_tracking.enabled'] ?? false;

  const query = new URLSearchParams({
    values,
    ...(preordered ? { preordered: '1' } : {}),
    ...(category ? { category } : {}),
    ...(locationId ? { locationId } : {}),
    ...(otherCosts ? {} : { other: '0' }),
  }).toString();
  const summary = useQuery({
    queryKey: [collectionId, 'insurance-summary', query],
    queryFn: () => api<Summary>(inCollection(collectionId, `/export/insurance-summary?${query}`)),
  });
  const file = (ext: string) => inCollection(collectionId, `/export/insurance.${ext}?${query}`);
  const s = summary.data;
  const money = (minor: number) => (s ? formatMoney(minor, s.currency) : '');
  const missing = s
    ? s.kinds.reduce((a, k) => a + (s.totals.byKind[k]?.atCost ?? 0) + (s.totals.byKind[k]?.none ?? 0), 0)
    : 0;

  return (
    <Stack gap="md" pb="xl">
      <div>
        <Title order={2}>{t('title')}</Title>
        <Text c="dimmed" size="sm">
          {t('intro')}
        </Text>
      </div>

      <Paper withBorder p="md" radius="md">
        <Stack gap="sm">
          <div>
            <Text size="sm" fw={500} mb={4}>
              {t('valueToReport')}
            </Text>
            <SegmentedControl
              aria-label={t('valueToReport')}
              value={values}
              onChange={(v) => setValues(v as Values)}
              data={[
                { value: 'replacement', label: t('replacement') },
                { value: 'actual_cash', label: t('actualCash') },
                { value: 'both', label: t('both') },
              ]}
            />
            <Text size="xs" c="dimmed" mt={4}>
              {t('valueHint')}
            </Text>
          </div>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <Select
              label={t('category')}
              placeholder={t('allCategories')}
              data={categoryOptions()}
              value={category}
              onChange={setCategory}
              clearable
            />
            <ReferenceSelect
              collectionId={collectionId}
              kind="location"
              label={t('location')}
              placeholder={t('allLocations')}
              creatable={false}
              value={locationId}
              onChange={setLocationId}
            />
          </SimpleGrid>
          <Switch
            label={t('preorders')}
            description={t('preordersHint')}
            checked={preordered}
            onChange={(e) => setPreordered(e.currentTarget.checked)}
          />
          {spendOn && (
            <Switch
              label={t('otherCosts')}
              description={category || locationId ? t('otherCostsNarrowed') : t('otherCostsHint')}
              checked={otherCosts && !category && !locationId}
              disabled={!!category || !!locationId}
              onChange={(e) => setOtherCosts(e.currentTarget.checked)}
            />
          )}
        </Stack>
      </Paper>

      {s && (
        <Paper withBorder p="md" radius="md">
          <Title order={5} mb="xs">
            {t('whatsIn')}
          </Title>
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('category')}</Table.Th>
                <Table.Th ta="right">{t('items')}</Table.Th>
                {s.kinds.map((k) => (
                  <Table.Th key={k} ta="right">
                    {KIND_LABELS[k]}
                  </Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {Object.entries(s.byCategory).map(([cat, row]) => (
                <Table.Tr key={cat}>
                  <Table.Td>{CATEGORY_LABELS[cat] ?? cat}</Table.Td>
                  <Table.Td ta="right">{row.items}</Table.Td>
                  {s.kinds.map((k) => (
                    <Table.Td key={k} ta="right">
                      {money(row.byKind[k]?.totalMinor ?? 0)}
                    </Table.Td>
                  ))}
                </Table.Tr>
              ))}
              {s.otherCosts.count > 0 && (
                <Table.Tr>
                  <Table.Td>{t('otherCostsRow')}</Table.Td>
                  <Table.Td ta="right">{s.otherCosts.count}</Table.Td>
                  {s.kinds.map((k) => (
                    <Table.Td key={k} ta="right">
                      {money(s.otherCosts.totalMinor)}
                    </Table.Td>
                  ))}
                </Table.Tr>
              )}
              <Table.Tr>
                <Table.Td fw={600}>{t('total')}</Table.Td>
                <Table.Td ta="right" fw={600}>
                  {s.totals.items + s.otherCosts.count}
                </Table.Td>
                {s.kinds.map((k) => (
                  <Table.Td key={k} ta="right" fw={600}>
                    {money(s.grandTotalMinor[k] ?? 0)}
                  </Table.Td>
                ))}
              </Table.Tr>
            </Table.Tbody>
          </Table>
          <Stack gap={4} mt="sm">
            {s.kinds.map((k) => {
              const kt = s.totals.byKind[k];
              if (!kt) return null;
              return (
                <Text key={k} size="sm" c="dimmed">
                  {kt.none
                    ? t('basisNone', { kind: KIND_LABELS[k], valued: kt.valued, atCost: kt.atCost, none: kt.none })
                    : t('basis', { kind: KIND_LABELS[k], valued: kt.valued, atCost: kt.atCost })}
                </Text>
              );
            })}
            {s.otherCosts.count > 0 && (
              <Text size="sm" c="dimmed">
                {t('otherCostsBasis', { count: s.otherCosts.count })}
              </Text>
            )}
            {s.otherCosts.leftOut > 0 && (
              <Text size="sm" c="dimmed">
                {t('otherCostsLeftOut', { count: s.otherCosts.leftOut })}
              </Text>
            )}
            <Text size="sm" c="dimmed">
              {t('files', { photos: s.photos, receipts: s.receipts })}
            </Text>
          </Stack>
          {missing > 0 && (
            <Alert color="brass" icon={<IconInfoCircle size={18} />} mt="sm">
              {t('missing')}{' '}
              <Anchor component={Link} to={`/c/${collectionId}/items`} size="sm">
                {t('goToItems')}
              </Anchor>
            </Alert>
          )}
        </Paper>
      )}

      <Group>
        <Button
          component="a"
          href={file('zip')}
          download
          leftSection={<IconDownload size={16} />}
          disabled={!s || s.totals.items + s.otherCosts.count === 0}
        >
          {t('zip')}
        </Button>
        <Button
          component="a"
          href={file('pdf')}
          download
          variant="default"
          leftSection={<IconFileTypePdf size={16} />}
          disabled={!s || s.totals.items + s.otherCosts.count === 0}
        >
          {t('pdf')}
        </Button>
        <Button
          component="a"
          href={file('csv')}
          download
          variant="default"
          leftSection={<IconFileTypeCsv size={16} />}
          disabled={!s || s.totals.items + s.otherCosts.count === 0}
        >
          {t('csv')}
        </Button>
      </Group>
      {s && s.totals.items + s.otherCosts.count === 0 && (
        <Text size="sm" c="dimmed">
          {t('noItems')}
        </Text>
      )}
    </Stack>
  );
}
