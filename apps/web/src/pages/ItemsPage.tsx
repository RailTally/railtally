// Item list (roadmap 1.17): a dense, sortable table (decided 2026-11-24), opening on owned
// items. Filters live in the URL so a reload or a shared link keeps them.

import {
  Anchor,
  Badge,
  Box,
  Button,
  Group,
  Image,
  Pagination,
  ScrollArea,
  Select,
  Stack,
  Table,
  Tabs,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconChevronDown, IconChevronUp, IconDownload, IconPlus, IconSearch, IconSelector } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { fileUrl } from '../components/Attachments.tsx';
import {
  CATEGORY_LABELS,
  CATEGORY_PLURALS,
  categoryOptions,
  STATUS_COLORS,
  STATUS_LABELS,
  STATUS_VIEWS,
} from '../lib/labels.ts';
import { type Category, type ItemSummary, useItemSummaries, useReferenceList } from '../lib/queries.ts';

const PAGE_SIZE = 50;

type SortKey = 'displayName' | 'manufacturerName' | 'catalogNumber' | 'road' | 'scaleName' | 'locationName' | 'status';

const COLUMNS: { key: SortKey; label: string; value: (i: ItemSummary) => string }[] = [
  { key: 'displayName', label: 'Name', value: (i) => i.displayName ?? '' },
  { key: 'manufacturerName', label: 'Maker', value: (i) => i.manufacturerName ?? '' },
  { key: 'catalogNumber', label: 'Catalog #', value: (i) => i.catalogNumber ?? '' },
  { key: 'road', label: 'Road and number', value: (i) => roadLabel(i) },
  { key: 'scaleName', label: 'Scale', value: (i) => i.scaleName ?? '' },
  { key: 'locationName', label: 'Location', value: (i) => i.locationName ?? '' },
  { key: 'status', label: 'Status', value: (i) => STATUS_LABELS[i.status] },
];

export function roadLabel(i: Pick<ItemSummary, 'reportingMark' | 'roadName' | 'roadNumber'>): string {
  const road = i.reportingMark ?? i.roadName;
  return [road, i.roadNumber].filter(Boolean).join(' ');
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** All items, or one category's tab when `category` is given (sidebar entries). */
export function ItemsPage({ category }: { category?: Category } = {}) {
  const { collectionId = '' } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const view = STATUS_VIEWS.find((v) => v.value === params.get('view')) ?? STATUS_VIEWS[0];
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [debounced] = useDebouncedValue(search, 250);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean } | null>(null);
  const [page, setPage] = useState(1);

  const set = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
    setPage(1);
  };

  // Keep ?q= in step with the (debounced) search box.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the debounced text should trigger this
  useEffect(() => {
    if ((params.get('q') ?? '') !== debounced) set('q', debounced || null);
  }, [debounced]);

  const items = useItemSummaries(collectionId, {
    statuses: view?.statuses ?? [],
    category: category ?? params.get('category') ?? undefined,
    locationId: params.get('location') ?? undefined,
    tagId: params.get('tag') ?? undefined,
    q: debounced,
  });
  const locations = useReferenceList(collectionId, 'location');
  const tags = useReferenceList(collectionId, 'tag');

  const rows = useMemo(() => {
    const list = items.data ?? [];
    if (!sort) return list; // server order: best search match first, else newest first
    const col = COLUMNS.find((c) => c.key === sort.key);
    if (!col) return list;
    const sorted = [...list].sort((a, b) => collator.compare(col.value(a), col.value(b)));
    return sort.desc ? sorted.reverse() : sorted;
  }, [items.data, sort]);
  const pageRows = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const filtered = Boolean(debounced || params.get('category') || params.get('location') || params.get('tag'));

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s?.key !== key ? { key, desc: false } : s.desc ? null : { key, desc: true }));

  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <Title order={2}>{category ? CATEGORY_PLURALS[category] : 'All items'}</Title>
        <Group gap="xs">
          <Button
            variant="default"
            leftSection={<IconDownload size={16} />}
            component="a"
            href={`/api/collections/${collectionId}/export/items.csv?${new URLSearchParams(
              Object.entries({
                status: (view?.statuses ?? []).join(','),
                category: category ?? params.get('category') ?? '',
                locationId: params.get('location') ?? '',
                tagId: params.get('tag') ?? '',
                q: debounced,
              }).filter(([, v]) => v),
            )}`}
            download
          >
            Export CSV
          </Button>
          <Button
            leftSection={<IconPlus size={16} />}
            component={Link}
            to={`/c/${collectionId}/items/new${category ? `?category=${category}` : ''}`}
          >
            {category ? `Add ${CATEGORY_LABELS[category].toLowerCase()}` : 'Add item'}
          </Button>
        </Group>
      </Group>

      <Tabs value={view?.value ?? 'owned'} onChange={(v) => set('view', v === 'owned' ? null : v)}>
        <Tabs.List>
          {STATUS_VIEWS.map((v) => (
            <Tabs.Tab key={v.value} value={v.value}>
              {v.label}
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs>

      <Group gap="xs" wrap="wrap">
        <TextInput
          placeholder="Search names, roads, numbers…"
          leftSection={<IconSearch size={16} />}
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
          style={{ flex: '1 1 260px' }}
          aria-label="Search items"
        />
        {!category && (
          <Select
            placeholder="Any category"
            data={categoryOptions()}
            value={params.get('category')}
            onChange={(v) => set('category', v)}
            clearable
            w={170}
            aria-label="Category"
          />
        )}
        <Select
          placeholder="Any location"
          data={(locations.data ?? []).map((l) => ({ value: l.id, label: l.name }))}
          value={params.get('location')}
          onChange={(v) => set('location', v)}
          clearable
          searchable
          w={170}
          aria-label="Location"
        />
        <Select
          placeholder="Any tag"
          data={(tags.data ?? []).map((t) => ({ value: t.id, label: t.name }))}
          value={params.get('tag')}
          onChange={(v) => set('tag', v)}
          clearable
          searchable
          w={150}
          aria-label="Tag"
        />
      </Group>

      {items.isError && <Text c="red">{items.error.message}</Text>}

      {items.data && rows.length === 0 ? (
        <EmptyState filtered={filtered} view={view?.label ?? ''} />
      ) : (
        <ScrollArea type="auto">
          <Table miw={880} striped={false} stickyHeader>
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={48} aria-label="Photo" />
                {COLUMNS.map((c) => (
                  <Table.Th key={c.key}>
                    <UnstyledButton onClick={() => toggleSort(c.key)} aria-label={`Sort by ${c.label}`}>
                      <Group gap={4} wrap="nowrap">
                        <Text fw={600} size="sm">
                          {c.label}
                        </Text>
                        {sort?.key !== c.key ? (
                          <IconSelector size={14} opacity={0.4} />
                        ) : sort.desc ? (
                          <IconChevronDown size={14} />
                        ) : (
                          <IconChevronUp size={14} />
                        )}
                      </Group>
                    </UnstyledButton>
                  </Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody style={{ opacity: items.isPlaceholderData ? 0.6 : 1 }}>
              {pageRows.map((i) => (
                <Table.Tr
                  key={i.id}
                  onClick={() => navigate(`/c/${collectionId}/items/${i.id}`)}
                  style={{ cursor: 'pointer' }}
                >
                  <Table.Td py={4}>
                    {i.primaryPhotoId ? (
                      <Image
                        src={fileUrl(collectionId, i.primaryPhotoId, true)}
                        alt=""
                        w={40}
                        h={30}
                        radius="xs"
                        fit="cover"
                      />
                    ) : (
                      <Box w={40} h={30} bg="var(--mantine-color-default-hover)" style={{ borderRadius: 2 }} />
                    )}
                  </Table.Td>
                  <Table.Td>
                    <Anchor
                      component={Link}
                      to={`/c/${collectionId}/items/${i.id}`}
                      onClick={(e) => e.stopPropagation()}
                      c="inherit"
                      fw={500}
                      size="sm"
                    >
                      {i.displayName ?? (
                        <Text span c="dimmed">
                          Unnamed {CATEGORY_LABELS[i.category].toLowerCase()}
                        </Text>
                      )}
                    </Anchor>
                    {i.role === 'pack' && (
                      <Badge size="xs" variant="light" color="gray" ml={6}>
                        Pack
                      </Badge>
                    )}
                    {i.trackingMode === 'lot' && (
                      <Badge size="xs" variant="light" color="gray" ml={6}>
                        Lot
                      </Badge>
                    )}
                  </Table.Td>
                  <Table.Td>{i.manufacturerName}</Table.Td>
                  <Table.Td ff="monospace" fz="xs">
                    {i.catalogNumber}
                  </Table.Td>
                  <Table.Td>{roadLabel(i)}</Table.Td>
                  <Table.Td>{i.scaleName}</Table.Td>
                  <Table.Td>{i.locationName}</Table.Td>
                  <Table.Td>
                    <Badge variant="light" color={STATUS_COLORS[i.status]} size="sm">
                      {STATUS_LABELS[i.status]}
                    </Badge>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      )}

      <Group justify="space-between">
        <Text size="sm" c="dimmed">
          {items.data ? `${rows.length} item${rows.length === 1 ? '' : 's'}` : 'Loading…'}
          {rows.length >= 1000 && ' (showing the first 1000; narrow the search to see more)'}
        </Text>
        {rows.length > PAGE_SIZE && (
          <Pagination total={Math.ceil(rows.length / PAGE_SIZE)} value={page} onChange={setPage} size="sm" />
        )}
      </Group>
    </Stack>
  );
}

function EmptyState({ filtered, view }: { filtered: boolean; view: string }) {
  return (
    <Stack align="center" py="xl" gap={6}>
      <Text fw={500}>{filtered ? 'No items match' : `No ${view.toLowerCase()} items yet`}</Text>
      <Text c="dimmed" size="sm">
        {filtered ? 'Try fewer filters or another search.' : 'Add your first item to start your collection.'}
      </Text>
    </Stack>
  );
}
