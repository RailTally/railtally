// Insurance report (roadmap 2.10, decided 2026-11-26): pick which value to report
// (replacement, actual cash or both), optionally add preorders or narrow to one category or
// location, see the totals, then download the package (ZIP: PDF + CSV + photos + receipts)
// or the PDF or CSV alone. Items without a valuation use what they cost, marked as such.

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
import { Link, useParams } from 'react-router';
import { ReferenceSelect } from '../components/ReferenceSelect.tsx';
import { api, inCollection } from '../lib/api.ts';
import { CATEGORY_PLURALS, categoryOptions } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';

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
  photos: number;
  receipts: number;
}

const KIND_LABELS: Record<Kind, string> = { replacement: 'Replacement value', actual_cash: 'Actual cash value' };
const CATEGORY_LABELS: Record<string, string> = CATEGORY_PLURALS;

export function InsurancePage() {
  const { collectionId = '' } = useParams();
  const [values, setValues] = useState<Values>('replacement');
  const [preordered, setPreordered] = useState(false);
  const [category, setCategory] = useState<string | null>(null);
  const [locationId, setLocationId] = useState<string | null>(null);

  const query = new URLSearchParams({
    values,
    ...(preordered ? { preordered: '1' } : {}),
    ...(category ? { category } : {}),
    ...(locationId ? { locationId } : {}),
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
    <Stack maw={860} gap="md" pb="xl">
      <div>
        <Title order={2}>Insurance report</Title>
        <Text c="dimmed" size="sm">
          A package to hand your insurer: a PDF with a summary and every item with its photo and value, the same list as
          a spreadsheet (CSV), and all photos and receipts in one ZIP.
        </Text>
      </div>

      <Paper withBorder p="md" radius="md">
        <Stack gap="sm">
          <div>
            <Text size="sm" fw={500} mb={4}>
              Value to report
            </Text>
            <SegmentedControl
              value={values}
              onChange={(v) => setValues(v as Values)}
              data={[
                { value: 'replacement', label: 'Replacement' },
                { value: 'actual_cash', label: 'Actual cash' },
                { value: 'both', label: 'Both' },
              ]}
            />
            <Text size="xs" c="dimmed" mt={4}>
              Replacement: what it would cost to buy again today. Actual cash: replacement less wear (what many policies
              pay out). Ask your insurer which they need.
            </Text>
          </div>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <Select
              label="Category"
              placeholder="All categories"
              data={categoryOptions()}
              value={category}
              onChange={setCategory}
              clearable
            />
            <ReferenceSelect
              collectionId={collectionId}
              kind="location"
              label="Location"
              placeholder="All locations"
              creatable={false}
              value={locationId}
              onChange={setLocationId}
            />
          </SimpleGrid>
          <Switch
            label="Include preorders"
            description="Listed as not yet delivered, at what they cost."
            checked={preordered}
            onChange={(e) => setPreordered(e.currentTarget.checked)}
          />
        </Stack>
      </Paper>

      {s && (
        <Paper withBorder p="md" radius="md">
          <Title order={5} mb="xs">
            What's in it
          </Title>
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Category</Table.Th>
                <Table.Th ta="right">Items</Table.Th>
                {s.kinds.map((k) => (
                  <Table.Th key={k} ta="right">
                    {KIND_LABELS[k]}
                  </Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {Object.entries(s.byCategory).map(([cat, t]) => (
                <Table.Tr key={cat}>
                  <Table.Td>{CATEGORY_LABELS[cat] ?? cat}</Table.Td>
                  <Table.Td ta="right">{t.items}</Table.Td>
                  {s.kinds.map((k) => (
                    <Table.Td key={k} ta="right">
                      {money(t.byKind[k]?.totalMinor ?? 0)}
                    </Table.Td>
                  ))}
                </Table.Tr>
              ))}
              <Table.Tr>
                <Table.Td fw={600}>Total</Table.Td>
                <Table.Td ta="right" fw={600}>
                  {s.totals.items}
                </Table.Td>
                {s.kinds.map((k) => (
                  <Table.Td key={k} ta="right" fw={600}>
                    {money(s.totals.byKind[k]?.totalMinor ?? 0)}
                  </Table.Td>
                ))}
              </Table.Tr>
            </Table.Tbody>
          </Table>
          <Stack gap={4} mt="sm">
            {s.kinds.map((k) => {
              const t = s.totals.byKind[k];
              if (!t) return null;
              return (
                <Text key={k} size="sm" c="dimmed">
                  {KIND_LABELS[k]}: {t.valued} from a recorded value, {t.atCost} at what you paid
                  {t.none ? `, ${t.none} with no value (not in the total)` : ''}.
                </Text>
              );
            })}
            <Text size="sm" c="dimmed">
              {s.photos} photos and {s.receipts} receipts go in the ZIP.
            </Text>
          </Stack>
          {missing > 0 && (
            <Alert color="brass" icon={<IconInfoCircle size={18} />} mt="sm">
              Items without a recorded value use what you paid, marked "purchase cost (no valuation)". To report current
              values, use Add value on each item's page.{' '}
              <Anchor component={Link} to={`/c/${collectionId}/items`} size="sm">
                Go to items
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
          disabled={!s?.totals.items}
        >
          Download package (ZIP)
        </Button>
        <Button
          component="a"
          href={file('pdf')}
          download
          variant="default"
          leftSection={<IconFileTypePdf size={16} />}
          disabled={!s?.totals.items}
        >
          PDF only
        </Button>
        <Button
          component="a"
          href={file('csv')}
          download
          variant="default"
          leftSection={<IconFileTypeCsv size={16} />}
          disabled={!s?.totals.items}
        >
          CSV only
        </Button>
      </Group>
      {s && s.totals.items === 0 && (
        <Text size="sm" c="dimmed">
          No items match these choices.
        </Text>
      )}
    </Stack>
  );
}
