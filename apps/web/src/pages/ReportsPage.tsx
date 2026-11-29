// Reports (roadmap 2.12, decided 2026-11-26): one page, three tabs. Duplicate road numbers,
// underweight cars (NMRA RP-20.1) and the wheelset planner; every row links to the item.

import { Anchor, Badge, Loader, Paper, Stack, Table, Tabs, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, inCollection } from '../lib/api.ts';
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

export function ReportsPage() {
  const { collectionId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'duplicates';
  const link = (id: string) => `/c/${collectionId}/items/${id}`;
  const road = (i: ReportItem) => [i.road, i.roadNumber].filter(Boolean).join(' ');

  return (
    <Stack maw={960} gap="md" pb="xl">
      <Title order={2}>Reports</Title>
      <Tabs value={tab} onChange={(v) => v && setParams({ tab: v }, { replace: true })}>
        <Tabs.List>
          <Tabs.Tab value="duplicates">Duplicate road numbers</Tabs.Tab>
          <Tabs.Tab value="weights">Underweight cars</Tabs.Tab>
          <Tabs.Tab value="wheelsets">Wheelset planner</Tabs.Tab>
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
      </Tabs>
    </Stack>
  );
}

function Duplicates({ collectionId, link }: { collectionId: string; link: (id: string) => string }) {
  const q = useQuery({
    queryKey: [collectionId, 'reports', 'duplicates'],
    queryFn: () => api<{ groups: DuplicateGroup[] }>(inCollection(collectionId, '/reports/duplicates')),
  });
  if (!q.data) return <Loader />;
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        Owned and preordered cars and locomotives lettered the same with the same number. Identical cars bought as a set
        show up here until they're renumbered.
      </Text>
      {q.data.groups.length === 0 ? (
        <Text size="sm">No duplicates.</Text>
      ) : (
        q.data.groups.map((g) => (
          <Paper key={g.label} withBorder p="sm" radius="md">
            <Text fw={600} size="sm" mb={4}>
              {g.label}{' '}
              <Badge size="sm" variant="light" color="brass">
                {g.items.length} items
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
  if (!q.data) return <Loader />;
  const r = q.data;
  const metric = units.system === 'metric';
  // Core gives both; each is rounded from the exact value, so 20 g never shows as 20.1 g.
  const len = (w: WeightRow) => (metric ? String(w.lengthMm) : w.lengthIn.toFixed(2));
  const wt = (oz: number, g: number) => (metric ? g.toFixed(1) : oz.toFixed(2));
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        NMRA RP-20.1 recommended weight: a starting weight plus so much per inch of car body length (HO 1 oz + 0.5
        oz/in, N 0.5 oz + 0.15 oz/in, S 2 oz + 0.5 oz/in, O 5 oz + 1 oz/in; TT and HOn3, Sn3 and On3 narrow gauge too).
        {metric ? ' Shown here in grams and millimetres.' : ''} Uses the weight and length on each car's page. {r.ok}{' '}
        cars meet it, {r.notWeighed} have no weight or length yet
        {r.otherScale ? `, ${r.otherScale} are in a scale not covered here` : ''}.
      </Text>
      {r.underweight.length === 0 ? (
        <Text size="sm">No underweight cars among those weighed.</Text>
      ) : (
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Car</Table.Th>
              <Table.Th>Scale</Table.Th>
              <Table.Th ta="right">Length ({units.modelLength.label})</Table.Th>
              <Table.Th ta="right">Weight ({units.weight.label})</Table.Th>
              <Table.Th ta="right">Recommended</Table.Th>
              <Table.Th ta="right">Add</Table.Th>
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
  if (!q.data) return <Loader />;
  const { groups, unknownWheels } = q.data;
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        Owned cars still on plastic wheels, grouped by wheel size and axle length: what to buy to swap them for metal.
        One wheelset per axle; 4 axles are assumed when a car's axle count isn't recorded.
        {unknownWheels ? ` ${unknownWheels} cars have no wheel type recorded and aren't counted.` : ''}
      </Text>
      {groups.length === 0 ? (
        <Text size="sm">No cars on plastic wheels.</Text>
      ) : (
        groups.map((g) => (
          <Paper key={`${g.wheelDiameterIn}-${g.axleLength}`} withBorder p="sm" radius="md">
            <Text fw={600} size="sm">
              {g.wheelsets} × {g.wheelDiameterIn ? `${g.wheelDiameterIn}"` : 'unknown size'}{' '}
              {g.axleLength ? `${g.axleLength} axle` : '(axle length not recorded)'} wheelsets
            </Text>
            <Text size="xs" c="dimmed" mb={4}>
              {g.cars} car{g.cars === 1 ? '' : 's'}
              {g.assumedAxles ? ` · ${g.assumedAxles} with axle count assumed` : ''}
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
