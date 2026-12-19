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
  IconPrinter,
  IconSearch,
  IconSelector,
  IconTable,
  IconTag,
} from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { fileUrl } from '../components/Attachments.tsx';
import { useItemOwners } from '../components/ItemOwners.tsx';
import { clampPage, ListPager, usePageSize } from '../components/ListPager.tsx';
import { LoadError } from '../components/LoadError.tsx';
import { PrintListModal } from '../components/PrintListModal.tsx';
import { ReceiveModal } from '../components/ReceiveModal.tsx';
import { SaleSheetModal } from '../components/SaleSheetModal.tsx';
import { SellModal } from '../components/SellModal.tsx';
import { TransferModal } from '../components/TransferModal.tsx';
import i18n from '../i18n/index.ts';
import { useCollections } from '../lib/auth.ts';
import { fuzzyDateLabel, PRIORITY_LABELS } from '../lib/items.ts';
import { CATEGORY_PLURALS, categoryOptions, STATUS_COLORS, STATUS_LABELS, STATUS_VIEWS } from '../lib/labels.ts';
import { rememberList, restoredListState } from '../lib/list-return.ts';
import { formatMoney } from '../lib/money.ts';
import { usePageTitle } from '../lib/page-title.ts';
import {
  type Category,
  type ItemSummary,
  useItemSummaries,
  usePreferences,
  useReferenceList,
  useSavePreferences,
  useSettings,
} from '../lib/queries.ts';

interface Column {
  key: string;
  readonly label: string;
  /** Sort value. */
  value: (i: ItemSummary) => string;
  align?: 'right';
}

const pad = (n: number | null | undefined, missing: number) => String(n ?? missing).padStart(12, '0');

// First column (decided 2026-11-27): rolling stock shows its car type and sub-type instead of the
// model text ("50' Box Car" told cars apart poorly); items without one keep the model/name.
type ColumnLabel = keyof typeof import('../locales/en/items.json')['list']['col'];
/** A column whose heading reads the current language each time it's shown. */
const column = (key: string, label: ColumnLabel, value: (i: ItemSummary) => string, align?: 'right'): Column => ({
  key,
  value,
  align,
  get label() {
    return i18n.t(`items:list.col.${label}`);
  },
});
/** What the first column shows: car type, a locomotive's prototype model, else the name. */
export const firstColumnText = (i: ItemSummary): string | null =>
  i.carType ?? (i.category === 'locomotive' ? i.prototypeModel : null) ?? i.displayName;
const NAME = column('displayName', 'name', (i) => firstColumnText(i) ?? '');
const nameLabel = (category: Category | undefined) =>
  i18n.t(
    category === 'rolling_stock'
      ? 'items:list.col.carType'
      : category === 'locomotive'
        ? 'items:list.col.model'
        : category
          ? 'items:list.col.name'
          : 'items:list.col.typeModel',
  );
const MAKER = column('manufacturerName', 'maker', (i) => i.manufacturerName ?? '');
const CATALOG = column('catalogNumber', 'catalog', (i) => i.catalogNumber ?? '');
const ROAD = column('road', 'road', (i) => roadLabel(i));
const SCALE = column('scaleName', 'scale', (i) => i.scaleName ?? '');
const LOCATION = column('locationName', 'location', (i) => i.locationName ?? '');
const OWNER = column('ownerName', 'owner', (i) => i.ownerName ?? '');
const STATUS = column('status', 'status', (i) => STATUS_LABELS[i.status]);
const EXPECTED = column('eta', 'expected', (i) => i.etaOn ?? '9999');
const SLIPS = column('slips', 'slips', (i) => pad(i.slipCount, 0), 'right');
const RETAILER = column('retailer', 'retailer', (i) => i.purchase?.retailerName ?? '');
const DUE = column('due', 'due', (i) => pad(i.purchase?.itemBalanceDueMinor, 0), 'right');
const MAX_PRICE = column('maxPrice', 'maxPrice', (i) => pad(i.wishlistMaxPriceMinor, 999999999999), 'right');
const PRIORITY = column('priority', 'priority', (i) => pad(i.wishlistPriority, 9));
const ASKING = column('asking', 'asking', (i) => pad(i.askingPriceMinor, 999999999999), 'right');
const COST = column('cost', 'cost', (i) => pad(i.pricing?.costMinor, 999999999999), 'right');
const VALUE = column('value', 'value', (i) => pad(i.pricing?.valueMinor, 999999999999), 'right');

export function columnsFor(view: string, category?: Category, withOwner = false): Column[] {
  const NAME_COL = { ...NAME, label: nameLabel(category) };
  // Only locomotives and rolling stock have road name and number (on the item form too); the
  // all-items list keeps the column for those.
  const hasRoad = !category || category === 'locomotive' || category === 'rolling_stock';
  const cols = baseColumns(view)
    .filter((c) => hasRoad || c.key !== ROAD.key)
    .map((c) => (c.key === NAME.key ? NAME_COL : c));
  // Club collections with item owners get an Owner column (decided 2026-11-28).
  return withOwner ? [...cols, OWNER] : cols;
}

function baseColumns(view: string): Column[] {
  // Road and number second: it's what tells two cars apart (decided 2026-11-27).
  if (view === 'preordered') return [NAME, ROAD, MAKER, CATALOG, EXPECTED, SLIPS, RETAILER, DUE];
  if (view === 'wishlist') return [NAME, ROAD, MAKER, CATALOG, SCALE, MAX_PRICE, PRIORITY];
  // For sale (FS1): the asking price beside what it cost and its latest value, to price against.
  if (view === 'for_sale') return [NAME, ROAD, MAKER, CATALOG, SCALE, ASKING, COST, VALUE];
  return [NAME, ROAD, MAKER, CATALOG, SCALE, LOCATION, STATUS];
}

/**
 * The saved order is shared by every category on a tab, and some categories hide a column (Road and
 * number on Vehicles). `full` is the whole tab's order, `visible` the new order of the shown columns:
 * shown columns take the shown slots in the new order, hidden ones stay exactly where they were.
 */
export function spliceVisible(full: string[], visible: string[]): string[] {
  const queue = [...visible];
  return full.map((k) => (visible.includes(k) ? (queue.shift() as string) : k));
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
  const { t } = useTranslation(['items', 'common']);
  usePageTitle(category ? CATEGORY_PLURALS[category] : t('list.allItems'));
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const view = STATUS_VIEWS.find((v) => v.value === params.get('view')) ?? STATUS_VIEWS[0];
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [debounced] = useDebouncedValue(search, 250);
  const location = useLocation();
  // Coming back from an item via its back link: start on the page and sort we left.
  const [restored] = useState(() => restoredListState(location.pathname, location.search, location.state));
  const [sort, setSort] = useState<{ key: string; desc: boolean } | null>(restored.sort);
  const [page, setPage] = useState(restored.page);
  const [pageSize, setPageSize] = usePageSize();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [receiving, setReceiving] = useState(false);
  const viewKey = view?.value ?? 'owned';
  const owners = useItemOwners(collectionId);
  const withOwner = (owners.data ?? []).length > 0;
  // Kept between renders, so the sorted rows below aren't re-sorted on every keypress or
  // ticked box (React audit RP-3). `t` changes with the language, which renames the columns.
  // biome-ignore lint/correctness/useExhaustiveDependencies: t is there for the language
  const defaultColumns = useMemo(() => columnsFor(viewKey, category, withOwner), [viewKey, category, withOwner, t]);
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
  const columns = useMemo(() => applyOrder(defaultColumns, savedOrder), [defaultColumns, savedOrder]);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const moveColumn = (from: string, to: string) => {
    if (from === to) return;
    const keys = columns.map((c) => c.key);
    const next = keys.filter((k) => k !== from);
    next.splice(next.indexOf(to) + (keys.indexOf(from) < keys.indexOf(to) ? 1 : 0), 0, from);
    // Owner included even where this collection hides it, so its saved place survives a reorder here.
    const fullDefault = columnsFor(viewKey, undefined, true).map((c) => c.key);
    const merged = spliceVisible(
      applyOrder(columnsFor(viewKey, undefined, true), savedOrder).map((c) => c.key),
      next,
    );
    saveOrder(merged.join() === fullDefault.join() ? null : merged);
  };
  const role = useCollections(true).data?.find((c) => c.id === collectionId)?.role;
  const canReceive = viewKey === 'preordered' && role !== 'viewer';
  const canSell = (viewKey === 'owned' || viewKey === 'for_sale') && role !== 'viewer';
  const canSelect = canReceive || canSell;
  const [selling, setSelling] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [saleSheetOpen, setSaleSheetOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const settings = useSettings(collectionId);
  // Clear selection and sort when the tab changes (not on first render, which may be restoring them).
  const shownView = useRef(viewKey);
  useEffect(() => {
    if (shownView.current === viewKey) return;
    shownView.current = viewKey;
    setSelected(new Set());
    setSort(null);
  }, [viewKey]);
  /** Opening an item remembers this list, so the item's back link returns here. */
  // The page shown (clamped when the list got shorter), not the one asked for (P6).
  const openItem = () => rememberList({ path: location.pathname, search: location.search, page: shownPage, sort });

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
    seriesId: params.get('series') ?? undefined,
    ownerMemberId: params.get('owner') ?? undefined,
    forSale: view?.forSale,
    q: debounced,
  });
  const locations = useReferenceList(collectionId, 'location');
  const tags = useReferenceList(collectionId, 'tag');
  // Hidden series too: "Show the cars" from a hidden series must name it in the filter, so it
  // can be seen and cleared. Only the chosen one is offered among the hidden.
  const allSeries = useReferenceList(collectionId, 'series', { hidden: true });
  const seriesOptions = (allSeries.data ?? []).filter((s) => !s.hidden || s.id === params.get('series'));

  const rows = useMemo(() => {
    let list = items.data ?? [];
    // Preorders: a set is one row; its pieces are on the set's page (2026-12-05, maintainer
    // request). A piece whose set isn't listed (preordered on its own) still shows.
    if (viewKey === 'preordered') {
      const listed = new Set(list.map((i) => i.id));
      list = list.filter((i) => !(i.partOfItemId && listed.has(i.partOfItemId)));
    }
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
  const shownPage = clampPage(page, rows.length, pageSize);
  const pageRows = rows.slice((shownPage - 1) * pageSize, shownPage * pageSize);
  const filtered = Boolean(
    debounced || params.get('category') || params.get('location') || params.get('tag') || params.get('series'),
  );

  const toggleSort = (key: string) =>
    setSort((s) => (s?.key !== key ? { key, desc: false } : s.desc ? null : { key, desc: true }));

  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <Title order={2}>{category ? CATEGORY_PLURALS[category] : t('list.allItems')}</Title>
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
                  series: params.get('series') ?? '',
                  owner: params.get('owner') ?? '',
                  q: debounced,
                }).filter(([, v]) => v),
              )}`}
            >
              {t('list.bulkEdit')}
            </Button>
          )}
          <Button variant="default" leftSection={<IconPrinter size={16} />} onClick={() => setPrintOpen(true)}>
            {t('list.print')}
          </Button>
          {viewKey === 'for_sale' && (
            <Button variant="default" leftSection={<IconTag size={16} />} onClick={() => setSaleSheetOpen(true)}>
              {t('list.saleSheet')}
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
                seriesId: params.get('series') ?? '',
                forSale: view?.forSale ? 'true' : '',
                ownerMemberId: params.get('owner') ?? '',
                q: debounced,
              }).filter(([, v]) => v),
            )}`}
            download
          >
            {t('list.exportCsv')}
          </Button>
          <Button.Group>
            <Button
              leftSection={<IconPlus size={16} />}
              component={Link}
              to={`/c/${collectionId}/items/new${category ? `?category=${category}` : ''}`}
            >
              {category ? t(`list.addCategory.${category}`) : t('list.addItem')}
            </Button>
            <Menu position="bottom-end">
              <Menu.Target>
                <Button
                  px={8}
                  aria-label={t('list.moreWays')}
                  style={{ borderLeft: '1px solid rgba(255,255,255,0.35)' }}
                >
                  <IconChevronDown size={16} />
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item component={Link} to={`/c/${collectionId}/sets/new`}>
                  {t('list.addSet')}
                  <Text size="xs" c="dimmed">
                    {t('list.addSetHint')}
                  </Text>
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Button.Group>
        </Group>
      </Group>

      <PrintListModal
        opened={printOpen}
        collectionId={collectionId}
        onClose={() => setPrintOpen(false)}
        units={settings.data?.collection.units}
        defaultTitle={t('print.defaultTitle', {
          view: view?.label ?? '',
          what: category ? CATEGORY_PLURALS[category] : t('list.allItems'),
        })}
        request={() => ({
          statuses: view?.statuses ?? [],
          forSale: view?.forSale || undefined,
          category: category ?? params.get('category') ?? undefined,
          locationId: params.get('location') ?? undefined,
          tagId: params.get('tag') ?? undefined,
          seriesId: params.get('series') ?? undefined,
          ownerMemberId: params.get('owner') ?? undefined,
          q: debounced || undefined,
          ids: rows.map((i) => i.id),
          columns: columns.map((c) => c.key),
        })}
      />
      {viewKey === 'for_sale' && collectionId && (
        <SaleSheetModal
          opened={saleSheetOpen}
          collectionId={collectionId}
          collectionName={settings.data?.collection.name ?? ''}
          onClose={() => setSaleSheetOpen(false)}
          filters={Object.fromEntries(
            Object.entries({
              category: category ?? params.get('category') ?? '',
              locationId: params.get('location') ?? '',
              tagId: params.get('tag') ?? '',
              seriesId: params.get('series') ?? '',
              ownerMemberId: params.get('owner') ?? '',
              q: debounced,
            }).filter(([, v]) => v),
          )}
        />
      )}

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
          placeholder={t('list.search')}
          leftSection={<IconSearch size={16} />}
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
          style={{ flex: '1 1 260px' }}
          aria-label={t('list.searchLabel')}
        />
        {!category && (
          <Select
            placeholder={t('list.anyCategory')}
            data={categoryOptions()}
            value={params.get('category')}
            onChange={(v) => set('category', v)}
            clearable
            w={170}
            aria-label={t('list.category')}
          />
        )}
        {(owners.data ?? []).length > 0 && (
          <Select
            placeholder={t('list.anyOwner')}
            data={[
              { value: 'collection', label: t('list.theCollection') },
              ...(owners.data ?? []).map((o) => ({ value: o.id, label: o.name })),
            ]}
            value={params.get('owner')}
            onChange={(v) => set('owner', v)}
            clearable
            searchable
            w={170}
            aria-label={t('list.owner')}
          />
        )}
        <Select
          placeholder={t('list.anyLocation')}
          data={(locations.data ?? []).map((l) => ({ value: l.id, label: l.name }))}
          value={params.get('location')}
          onChange={(v) => set('location', v)}
          clearable
          searchable
          w={170}
          aria-label={t('list.location')}
        />
        <Select
          placeholder={t('list.anyTag')}
          data={(tags.data ?? []).map((tag) => ({ value: tag.id, label: tag.name }))}
          value={params.get('tag')}
          onChange={(v) => set('tag', v)}
          clearable
          searchable
          w={150}
          aria-label={t('list.tag')}
        />
        {(seriesOptions.length > 0 || params.get('series')) && (
          <Select
            placeholder={t('list.anySeries')}
            data={seriesOptions.map((s) => ({ value: s.id, label: s.name }))}
            value={params.get('series')}
            onChange={(v) => set('series', v)}
            clearable
            searchable
            w={170}
            aria-label={t('list.series')}
          />
        )}
      </Group>

      {canSelect && selected.size > 0 && (
        <Group gap="xs">
          {canReceive ? (
            <Button onClick={() => setReceiving(true)}>{t('list.markArrived', { count: selected.size })}</Button>
          ) : (
            <>
              {/* Prices start from the collection's currency, so Sell waits for its settings (Codex Z2). */}
              <Button disabled={!settings.data} onClick={() => setSelling(true)}>
                {t('list.sell', { count: selected.size })}
              </Button>
              <Button variant="light" onClick={() => setTransferring(true)}>
                {t('list.moveGive', { count: selected.size })}
              </Button>
            </>
          )}
          <Button variant="subtle" color="gray" onClick={() => setSelected(new Set())}>
            {t('list.clearSelection')}
          </Button>
        </Group>
      )}
      {canReceive && selected.size === 0 && (items.data?.length ?? 0) > 0 && (
        <Text size="xs" c="dimmed">
          {t('list.tickArrived')}
        </Text>
      )}

      {items.isError && <LoadError error={items.error} retry={() => items.refetch()} />}
      {settings.isError && !settings.data && canSell && (
        <LoadError error={settings.error} retry={() => settings.refetch()} />
      )}

      {items.data && rows.length === 0 ? (
        <EmptyState filtered={filtered} view={viewKey} />
      ) : (
        <ScrollArea type="auto">
          <Table miw={880} striped={false} stickyHeader>
            <Table.Thead>
              <Table.Tr>
                {canSelect && (
                  <Table.Th w={36}>
                    <Checkbox
                      aria-label={t('list.selectAll')}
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
                <Table.Th w={48} aria-label={t('list.photo')} />
                {columns.map((c) => (
                  <Table.Th
                    key={c.key}
                    ta={c.align}
                    draggable
                    title={t('list.dragColumn')}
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
                    <UnstyledButton
                      onClick={() => toggleSort(c.key)}
                      aria-label={t('list.sortBy', { column: c.label })}
                    >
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
            {/* While the next page loads: the readable grey, not faded (WD-21). */}
            <Table.Tbody
              c={items.isPlaceholderData ? 'dimmed' : undefined}
              aria-busy={items.isPlaceholderData || undefined}
            >
              {pageRows.map((i) => (
                <Table.Tr
                  key={i.id}
                  onClick={() => {
                    openItem();
                    navigate(`/c/${collectionId}/items/${i.id}`);
                  }}
                  style={{ cursor: 'pointer' }}
                >
                  {canSelect && (
                    <Table.Td onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        aria-label={t('list.select')}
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
                        loading="lazy"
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
                          onClick={(e) => {
                            e.stopPropagation();
                            openItem();
                          }}
                          c="inherit"
                          fw={500}
                          size="sm"
                        >
                          {firstColumnText(i) ?? (
                            <Text span c="dimmed">
                              {t(`list.unnamed.${i.category}`)}
                            </Text>
                          )}
                        </Anchor>
                        {i.role === 'pack' && (
                          <Badge size="xs" variant="light" color="gray" ml={6}>
                            {t('list.set')}
                          </Badge>
                        )}
                        {i.trackingMode === 'lot' && (
                          <Badge size="xs" variant="light" color="gray" ml={6}>
                            {t('list.lot')}
                          </Badge>
                        )}
                      </Table.Td>
                    ) : (
                      <Table.Td key={c.key} ta={c.align} style={c.align ? { whiteSpace: 'nowrap' } : undefined}>
                        {cell(c.key, i)}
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
      {/* Only once the collection's currency is known: prices start from it (Codex Y5). */}
      {settings.data && (
        <SellModal
          opened={selling}
          collectionId={collectionId}
          currency={settings.data.collection.baseCurrency}
          items={(items.data ?? []).filter((i) => selected.has(i.id))}
          onClose={() => setSelling(false)}
        />
      )}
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
                // Sets are listed but not counted: the items in them are (also when the
                // Preordered tab shows a set as one row).
                const n = items.data.filter((r) => r.role !== 'pack').length;
                return t('list.count', { count: n });
              })()
            : t('common:loading')}
          {savedOrder && (
            <Button variant="subtle" color="gray" size="compact-xs" ml="xs" onClick={() => saveOrder(null)}>
              {t('list.resetColumns')}
            </Button>
          )}
        </Text>
        <ListPager total={rows.length} page={shownPage} pageSize={pageSize} onPage={setPage} onPageSize={setPageSize} />
      </Group>
    </Stack>
  );
}

function EmptyState({ filtered, view }: { filtered: boolean; view: (typeof STATUS_VIEWS)[number]['value'] }) {
  const { t } = useTranslation('items');
  return (
    <Stack align="center" py="xl" gap={6}>
      <Text fw={500}>{filtered ? t('list.noMatch') : t(`list.emptyView.${view}`)}</Text>
      <Text c="dimmed" size="sm">
        {filtered ? t('list.tryFewer') : t('list.addFirst')}
      </Text>
    </Stack>
  );
}

function cell(key: string, i: ItemSummary) {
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
              c={i.etaTiming === 'late' ? 'red' : i.etaTiming === 'due' ? 'orange' : undefined}
              fw={i.etaTiming === 'late' || i.etaTiming === 'due' ? 600 : undefined}
              title={
                i.etaTiming === 'late'
                  ? i18n.t('items:list.pastDueTitle')
                  : i.etaTiming === 'due'
                    ? i18n.t('items:list.dueNowTitle')
                    : undefined
              }
            >
              {fuzzyDateLabel(i.etaOn, i.etaPrecision)}
              {i.etaTiming === 'late' ? i18n.t('items:list.late') : ''}
            </Text>
          ) : (
            <Text span c="dimmed" size="sm">
              {i18n.t('items:list.notKnown')}
            </Text>
          )}
          {i.etaSuggestion && (
            <Badge size="xs" variant="light" color="grape" ml={6} title={i18n.t('items:list.claudeSuggests')}>
              {i18n.t('items:list.claude', { label: i.etaSuggestion.label })}
            </Badge>
          )}
        </>
      );
    case 'slips':
      return i.slipCount > 0 ? (
        <Badge variant="light" color={i.slipCount >= 3 ? 'red' : 'brass'} size="sm">
          {i18n.t('items:list.slips', { count: i.slipCount })}
        </Badge>
      ) : (
        <Text span c="dimmed">
          —
        </Text>
      );
    case 'retailer':
      return i.purchase?.retailerName ?? null;
    case 'due':
      // Each item's own balance: its price minus its own deposits and its share of payments for
      // the whole order (decided 2026-12-03; it was the whole order's balance, on its first row).
      if (!i.purchase) return null;
      return i.purchase.itemBalanceDueMinor > 0 ? (
        <Text span size="sm" fw={500}>
          {formatMoney(i.purchase.itemBalanceDueMinor, i.purchase.currency)}
        </Text>
      ) : (
        <Text span c="dimmed" size="sm">
          {i18n.t('items:list.paid')}
        </Text>
      );
    case 'asking':
      return i.askingPriceMinor != null ? formatMoney(i.askingPriceMinor, i.askingCurrency ?? 'USD') : null;
    case 'cost':
      return i.pricing?.costMinor != null ? formatMoney(i.pricing.costMinor, i.pricing.costCurrency) : null;
    case 'value':
      return i.pricing?.valueMinor != null ? formatMoney(i.pricing.valueMinor, i.pricing.valueCurrency ?? 'USD') : null;
    case 'maxPrice':
      return i.wishlistMaxPriceMinor != null ? formatMoney(i.wishlistMaxPriceMinor, i.wishlistCurrency ?? 'USD') : null;
    case 'priority':
      return i.wishlistPriority != null ? (
        <Badge
          variant="light"
          size="sm"
          color={i.wishlistPriority <= 1 ? 'red' : i.wishlistPriority === 2 ? 'brass' : 'gray'}
        >
          {PRIORITY_LABELS[i.wishlistPriority] ?? i18n.t('items:list.level', { level: i.wishlistPriority })}
        </Badge>
      ) : null;
    default:
      return null;
  }
}
