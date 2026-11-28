// Item list (roadmap 1.17): a dense, sortable table (decided 2026-11-24), opening on owned
// items. Filters live in the URL so a reload or a shared link keeps them.
// The Preordered and Wishlist tabs get their own columns (decided 2026-11-25): expected
// date, slips, retailer and balance due with "Mark arrived"; most I'll pay and priority.

import {
  Anchor,
  Badge,
  Box,
  Button,
  Checkbox,
  Group,
  Image,
  Menu,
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
import {
  IconChevronDown,
  IconChevronUp,
  IconDownload,
  IconPlus,
  IconSearch,
  IconSelector,
  IconTable,
} from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { fileUrl } from '../components/Attachments.tsx';
import { useItemOwners } from '../components/ItemOwners.tsx';
import { ReceiveModal } from '../components/ReceiveModal.tsx';
import { SellModal } from '../components/SellModal.tsx';
import { TransferModal } from '../components/TransferModal.tsx';
import { useCollections } from '../lib/auth.ts';
import { fuzzyDateLabel, PRIORITY_LABELS } from '../lib/items.ts';
import {
  CATEGORY_LABELS,
  CATEGORY_PLURALS,
  categoryOptions,
  STATUS_COLORS,
  STATUS_LABELS,
  STATUS_VIEWS,
} from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import {
  type Category,
  type ItemSummary,
  useItemSummaries,
  usePreferences,
  useReferenceList,
  useSavePreferences,
  useSettings,
} from '../lib/queries.ts';

const PAGE_SIZE = 50;

interface Column {
  key: string;
  label: string;
  /** Sort value. */
  value: (i: ItemSummary) => string;
  align?: 'right';
}

const pad = (n: number | null | undefined, missing: number) => String(n ?? missing).padStart(12, '0');

// First column (decided 2026-11-27): rolling stock shows its car type and sub-type instead of the
// model text ("50' Box Car" told cars apart poorly); items without one keep the model/name.
const NAME: Column = { key: 'displayName', label: 'Name', value: (i) => i.carType ?? i.displayName ?? '' };
const nameLabel = (category: Category | undefined) =>
  category === 'rolling_stock' ? 'Car type' : category ? 'Name' : 'Type / model';
const MAKER: Column = { key: 'manufacturerName', label: 'Maker', value: (i) => i.manufacturerName ?? '' };
const CATALOG: Column = { key: 'catalogNumber', label: 'Catalog #', value: (i) => i.catalogNumber ?? '' };
const ROAD: Column = { key: 'road', label: 'Road and number', value: (i) => roadLabel(i) };
const SCALE: Column = { key: 'scaleName', label: 'Scale', value: (i) => i.scaleName ?? '' };
const LOCATION: Column = { key: 'locationName', label: 'Location', value: (i) => i.locationName ?? '' };
const OWNER: Column = { key: 'ownerName', label: 'Owner', value: (i) => i.ownerName ?? '' };
const STATUS: Column = { key: 'status', label: 'Status', value: (i) => STATUS_LABELS[i.status] };
const EXPECTED: Column = { key: 'eta', label: 'Expected', value: (i) => i.etaOn ?? '9999' };
const SLIPS: Column = { key: 'slips', label: 'Pushed back', value: (i) => pad(i.slipCount, 0), align: 'right' };
const RETAILER: Column = { key: 'retailer', label: 'From', value: (i) => i.purchase?.retailerName ?? '' };
const DUE: Column = {
  key: 'due',
  label: 'Order balance',
  value: (i) => pad(i.purchase?.orderBalanceDueMinor, 0),
  align: 'right',
};
const MAX_PRICE: Column = {
  key: 'maxPrice',
  label: "Most I'll pay",
  value: (i) => pad(i.wishlistMaxPriceMinor, 999999999999),
  align: 'right',
};
const PRIORITY: Column = { key: 'priority', label: 'Priority', value: (i) => pad(i.wishlistPriority, 9) };

function columnsFor(view: string, category?: Category, withOwner = false): Column[] {
  const NAME_COL = { ...NAME, label: nameLabel(category) };
  const cols = baseColumns(view).map((c) => (c.key === NAME.key ? NAME_COL : c));
  // Club collections with item owners get an Owner column (decided 2026-11-28).
  return withOwner ? [...cols, OWNER] : cols;
}

function baseColumns(view: string): Column[] {
  // Road and number second: it's what tells two cars apart (decided 2026-11-27).
  if (view === 'preordered') return [NAME, ROAD, MAKER, CATALOG, EXPECTED, SLIPS, RETAILER, DUE];
  if (view === 'wishlist') return [NAME, ROAD, MAKER, CATALOG, SCALE, MAX_PRICE, PRIORITY];
  return [NAME, ROAD, MAKER, CATALOG, SCALE, LOCATION, STATUS];
}

/**
 * Column order, rearranged by dragging headers (decided 2026-11-27). Saved with the account
 * (preference `items.column_order`, per tab), so it follows the person to every device;
 * columns added later join at the end.
 */
function applyOrder(columns: Column[], keys: string[] | null): Column[] {
  if (!keys) return columns;
  const byKey = new Map(columns.map((c) => [c.key, c]));
  const ordered = keys.map((k) => byKey.get(k)).filter((c): c is Column => !!c);
  return [...ordered, ...columns.filter((c) => !keys.includes(c.key))];
}

export function roadLabel(
  i: Pick<ItemSummary, 'reportingMark' | 'roadName' | 'roadNumber'> & { letteredMark?: string | null },
): string {
  // Lettered for one company under another's mark: "Dow Chemical · GATX 12345".
  if (i.letteredMark && i.roadName)
    return `${i.roadName} · ${[i.letteredMark, i.roadNumber].filter(Boolean).join(' ')}`;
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
  const [sort, setSort] = useState<{ key: string; desc: boolean } | null>(null);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [receiving, setReceiving] = useState(false);
  const viewKey = view?.value ?? 'owned';
  const owners = useItemOwners(collectionId);
  const defaultColumns = columnsFor(viewKey, category, (owners.data ?? []).length > 0);
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  const allOrders = preferences.data?.['items.column_order'] ?? {};
  const savedOrder = allOrders[viewKey] ?? null;
  const saveOrder = (keys: string[] | null) => {
    const next = { ...allOrders };
    if (keys) next[viewKey] = keys;
    else delete next[viewKey];
    savePreferences({ 'items.column_order': next });
  };
  const columns = applyOrder(defaultColumns, savedOrder);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const moveColumn = (from: string, to: string) => {
    if (from === to) return;
    const keys = columns.map((c) => c.key);
    const next = keys.filter((k) => k !== from);
    next.splice(next.indexOf(to) + (keys.indexOf(from) < keys.indexOf(to) ? 1 : 0), 0, from);
    const isDefault = next.join() === defaultColumns.map((c) => c.key).join();
    saveOrder(isDefault ? null : next);
  };
  const role = useCollections(true).data?.find((c) => c.id === collectionId)?.role;
  const canReceive = viewKey === 'preordered' && role !== 'viewer';
  const canSell = viewKey === 'owned' && role !== 'viewer';
  const canSelect = canReceive || canSell;
  const [selling, setSelling] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const settings = useSettings(collectionId);
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear selection and sort when the tab changes
  useEffect(() => {
    setSelected(new Set());
    setSort(null);
  }, [viewKey]);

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
    ownerMemberId: params.get('owner') ?? undefined,
    q: debounced,
  });
  const locations = useReferenceList(collectionId, 'location');
  const tags = useReferenceList(collectionId, 'tag');

  const rows = useMemo(() => {
    const list = items.data ?? [];
    // Default order: wishlist by priority, preorders by expected date, else the server's
    // (best search match first, else newest first).
    const fallback = viewKey === 'wishlist' ? PRIORITY : viewKey === 'preordered' ? EXPECTED : null;
    if (!sort && fallback) return [...list].sort((a, b) => collator.compare(fallback.value(a), fallback.value(b)));
    if (!sort) return list;
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return list;
    const sorted = [...list].sort((a, b) => collator.compare(col.value(a), col.value(b)));
    return sort.desc ? sorted.reverse() : sorted;
  }, [items.data, sort, viewKey, columns]);
  const pageRows = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  // An order's balance is shown once, on its first row on the page.
  const firstOfOrder = new Set<string>();
  const seenOrders = new Set<string>();
  for (const i of pageRows) {
    const o = i.purchase?.orderId;
    if (o && !seenOrders.has(o)) {
      seenOrders.add(o);
      firstOfOrder.add(i.id);
    }
  }
  const filtered = Boolean(debounced || params.get('category') || params.get('location') || params.get('tag'));

  const toggleSort = (key: string) =>
    setSort((s) => (s?.key !== key ? { key, desc: false } : s.desc ? null : { key, desc: true }));

  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <Title order={2}>{category ? CATEGORY_PLURALS[category] : 'All items'}</Title>
        <Group gap="xs">
          {role !== 'viewer' && (
            <Button
              variant="default"
              leftSection={<IconTable size={16} />}
              component={Link}
              to={`/c/${collectionId}/items/bulk?${new URLSearchParams(
                Object.entries({
                  view: params.get('view') ?? '',
                  category: category ?? params.get('category') ?? '',
                  location: params.get('location') ?? '',
                  tag: params.get('tag') ?? '',
                  q: debounced,
                }).filter(([, v]) => v),
              )}`}
            >
              Bulk edit
            </Button>
          )}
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
          <Button.Group>
            <Button
              leftSection={<IconPlus size={16} />}
              component={Link}
              to={`/c/${collectionId}/items/new${category ? `?category=${category}` : ''}`}
            >
              {category ? `Add ${CATEGORY_LABELS[category].toLowerCase()}` : 'Add item'}
            </Button>
            <Menu position="bottom-end">
              <Menu.Target>
                <Button px={8} aria-label="More ways to add" style={{ borderLeft: '1px solid rgba(255,255,255,0.35)' }}>
                  <IconChevronDown size={16} />
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item component={Link} to={`/c/${collectionId}/sets/new`}>
                  Add a set
                  <Text size="xs" c="dimmed">
                    Starter set, multi-pack: locomotives, cars, track
                  </Text>
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Button.Group>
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
        {(owners.data ?? []).length > 0 && (
          <Select
            placeholder="Any owner"
            data={[
              { value: 'collection', label: 'The collection' },
              ...(owners.data ?? []).map((o) => ({ value: o.id, label: o.name })),
            ]}
            value={params.get('owner')}
            onChange={(v) => set('owner', v)}
            clearable
            searchable
            w={170}
            aria-label="Owner"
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

      {canSelect && selected.size > 0 && (
        <Group gap="xs">
          {canReceive ? (
            <Button onClick={() => setReceiving(true)}>Mark arrived ({selected.size})</Button>
          ) : (
            <>
              <Button onClick={() => setSelling(true)}>Sell ({selected.size})</Button>
              <Button variant="light" onClick={() => setTransferring(true)}>
                Move or give away ({selected.size})
              </Button>
            </>
          )}
          <Button variant="subtle" color="gray" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </Group>
      )}
      {canReceive && selected.size === 0 && (items.data?.length ?? 0) > 0 && (
        <Text size="xs" c="dimmed">
          Tick the items that arrived, then Mark arrived.
        </Text>
      )}

      {items.isError && <Text c="red">{items.error.message}</Text>}

      {items.data && rows.length === 0 ? (
        <EmptyState filtered={filtered} view={view?.label ?? ''} />
      ) : (
        <ScrollArea type="auto">
          <Table miw={880} striped={false} stickyHeader>
            <Table.Thead>
              <Table.Tr>
                {canSelect && (
                  <Table.Th w={36}>
                    <Checkbox
                      aria-label="Select all on this page"
                      checked={pageRows.length > 0 && pageRows.every((i) => selected.has(i.id))}
                      indeterminate={
                        pageRows.some((i) => selected.has(i.id)) && !pageRows.every((i) => selected.has(i.id))
                      }
                      onChange={(e) => {
                        const next = new Set(selected);
                        for (const i of pageRows) {
                          if (e.currentTarget.checked) next.add(i.id);
                          else next.delete(i.id);
                        }
                        setSelected(next);
                      }}
                    />
                  </Table.Th>
                )}
                <Table.Th w={48} aria-label="Photo" />
                {columns.map((c) => (
                  <Table.Th
                    key={c.key}
                    ta={c.align}
                    draggable
                    title="Drag to move this column"
                    onDragStart={(e) => {
                      setDragKey(c.key);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', c.key);
                    }}
                    onDragOver={(e) => {
                      if (!dragKey) return;
                      e.preventDefault();
                      setOverKey(c.key);
                    }}
                    onDragLeave={() => setOverKey((k) => (k === c.key ? null : k))}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragKey) moveColumn(dragKey, c.key);
                      setDragKey(null);
                      setOverKey(null);
                    }}
                    onDragEnd={() => {
                      setDragKey(null);
                      setOverKey(null);
                    }}
                    style={{
                      cursor: 'grab',
                      opacity: dragKey === c.key ? 0.4 : 1,
                      boxShadow:
                        overKey === c.key && dragKey !== c.key
                          ? 'inset 3px 0 0 var(--mantine-color-rtgreen-6)'
                          : undefined,
                    }}
                  >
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
                  {canSelect && (
                    <Table.Td onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        aria-label="Select"
                        checked={selected.has(i.id)}
                        onChange={(e) => {
                          const next = new Set(selected);
                          if (e.currentTarget.checked) next.add(i.id);
                          else next.delete(i.id);
                          setSelected(next);
                        }}
                      />
                    </Table.Td>
                  )}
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
                  {columns.map((c) =>
                    c.key === NAME.key ? (
                      <Table.Td key={c.key}>
                        <Anchor
                          component={Link}
                          to={`/c/${collectionId}/items/${i.id}`}
                          onClick={(e) => e.stopPropagation()}
                          c="inherit"
                          fw={500}
                          size="sm"
                        >
                          {i.carType ?? i.displayName ?? (
                            <Text span c="dimmed">
                              Unnamed {CATEGORY_LABELS[i.category].toLowerCase()}
                            </Text>
                          )}
                        </Anchor>
                        {i.role === 'pack' && (
                          <Badge size="xs" variant="light" color="gray" ml={6}>
                            Set
                          </Badge>
                        )}
                        {i.trackingMode === 'lot' && (
                          <Badge size="xs" variant="light" color="gray" ml={6}>
                            Lot
                          </Badge>
                        )}
                      </Table.Td>
                    ) : (
                      <Table.Td key={c.key} ta={c.align} style={c.align ? { whiteSpace: 'nowrap' } : undefined}>
                        {cell(c.key, i, firstOfOrder.has(i.id))}
                      </Table.Td>
                    ),
                  )}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      )}

      <TransferModal
        opened={transferring}
        collectionId={collectionId}
        items={(items.data ?? [])
          .filter((i) => selected.has(i.id))
          .map((i) => ({ id: i.id, displayName: i.displayName }))}
        onClose={() => setTransferring(false)}
        onDone={() => setSelected(new Set())}
      />
      <SellModal
        opened={selling}
        collectionId={collectionId}
        currency={settings.data?.collection.baseCurrency ?? 'USD'}
        items={(items.data ?? []).filter((i) => selected.has(i.id))}
        onClose={() => setSelling(false)}
      />
      <ReceiveModal
        opened={receiving}
        collectionId={collectionId}
        items={(items.data ?? []).filter((i) => selected.has(i.id))}
        onClose={() => setReceiving(false)}
        onDone={() => {
          setReceiving(false);
          setSelected(new Set());
        }}
      />

      <Group justify="space-between">
        <Text size="sm" c="dimmed">
          {items.data
            ? (() => {
                // Sets are listed but not counted: the items in them are.
                const n = rows.filter((r) => r.role !== 'pack').length;
                return `${n} item${n === 1 ? '' : 's'}`;
              })()
            : 'Loading…'}
          {rows.length >= 1000 && ' (showing the first 1000; narrow the search to see more)'}
          {savedOrder && (
            <Button variant="subtle" color="gray" size="compact-xs" ml="xs" onClick={() => saveOrder(null)}>
              Reset column order
            </Button>
          )}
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

function cell(key: string, i: ItemSummary, firstOfOrder: boolean) {
  switch (key) {
    case 'manufacturerName':
      return i.manufacturerName;
    case 'catalogNumber':
      return (
        <Text span ff="monospace" fz="xs">
          {i.catalogNumber}
        </Text>
      );
    case 'road':
      return roadLabel(i);
    case 'scaleName':
      return i.scaleName;
    case 'locationName':
      return i.locationName;
    case 'ownerName':
      return i.ownerName ?? '';
    case 'status':
      return (
        <Badge variant="light" color={STATUS_COLORS[i.status]} size="sm">
          {STATUS_LABELS[i.status]}
        </Badge>
      );
    case 'eta':
      // Late (whole expected period over) in red, due now in orange (decided 2026-11-27).
      return (
        <>
          {i.etaOn ? (
            <Text
              span
              size="sm"
              c={i.etaTiming === 'late' ? 'red.7' : i.etaTiming === 'due' ? 'orange.7' : undefined}
              fw={i.etaTiming === 'late' || i.etaTiming === 'due' ? 600 : undefined}
              title={i.etaTiming === 'late' ? 'Past due: check on it' : i.etaTiming === 'due' ? 'Due now' : undefined}
            >
              {fuzzyDateLabel(i.etaOn, i.etaPrecision)}
              {i.etaTiming === 'late' ? ' · late' : ''}
            </Text>
          ) : (
            <Text span c="dimmed" size="sm">
              Not known
            </Text>
          )}
          {i.etaSuggestion && (
            <Badge size="xs" variant="light" color="grape" ml={6} title="Claude suggests a new date: open the item">
              Claude: {i.etaSuggestion.label}
            </Badge>
          )}
        </>
      );
    case 'slips':
      return i.slipCount > 0 ? (
        <Badge variant="light" color={i.slipCount >= 3 ? 'red' : 'brass'} size="sm">
          {i.slipCount}×
        </Badge>
      ) : (
        <Text span c="dimmed">
          —
        </Text>
      );
    case 'retailer':
      return i.purchase?.retailerName ?? null;
    case 'due':
      if (!i.purchase || !firstOfOrder) return null;
      return i.purchase.orderBalanceDueMinor > 0 ? (
        <Text span size="sm" fw={500}>
          {formatMoney(i.purchase.orderBalanceDueMinor, i.purchase.currency)}
        </Text>
      ) : (
        <Text span c="dimmed" size="sm">
          Paid
        </Text>
      );
    case 'maxPrice':
      return i.wishlistMaxPriceMinor != null ? formatMoney(i.wishlistMaxPriceMinor, i.wishlistCurrency ?? 'USD') : null;
    case 'priority':
      return i.wishlistPriority != null ? (
        <Badge
          variant="light"
          size="sm"
          color={i.wishlistPriority <= 1 ? 'red' : i.wishlistPriority === 2 ? 'brass' : 'gray'}
        >
          {PRIORITY_LABELS[i.wishlistPriority] ?? `Level ${i.wishlistPriority}`}
        </Badge>
      ) : null;
    default:
      return null;
  }
}
