// Series checklists (roadmap 6.3 SR3; data-model §4 `series`): every series with its progress,
// and one series as a grid of its places, coloured have / on order / wanted / missing, with
// extras, releases and the cars behind them. Pasting a list adds the places you don't own yet.
// What you own is worked out by core from your items every time, never stored.

import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Group,
  Menu,
  Modal,
  Paper,
  Progress,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import {
  IconClipboardList,
  IconDots,
  IconGitMerge,
  IconLink,
  IconList,
  IconPencil,
  IconPlus,
  IconPrinter,
  IconTrash,
  IconUnlink,
  IconWorldSearch,
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { FindSeriesModal } from '../components/FindSeriesModal.tsx';
import { LoadError } from '../components/LoadError.tsx';
import { Loading } from '../components/Loading.tsx';
import { MergeModal, RefEntryModal } from '../components/RefEntryModal.tsx';
import { SeriesCatalogCard } from '../components/SeriesCatalogCard.tsx';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { useCollections } from '../lib/auth.ts';
import { STATUS_LABELS } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { type ItemSummary, type RefRow, useReferenceList, useSettings } from '../lib/queries.ts';

type EntryState = 'have' | 'on_order' | 'wanted' | 'missing';

interface ProgressCount {
  total: number;
  have: number;
  onOrder: number;
  wanted: number;
  missing: number;
  extras: number;
}

interface SeriesOverview {
  id: string;
  name: string;
  manufacturerId: string | null;
  description: string | null;
  hidden: boolean;
  regular: ProgressCount;
  special: ProgressCount;
}

interface SeriesEntry {
  id: string;
  number: string | null;
  label: string;
  kind: 'regular' | 'special';
  note: string | null;
  position: number;
  version: number;
  productIds: string[];
}

interface SeriesDetail {
  series: RefRow & { manufacturerId: string | null; description: string | null };
  entries: {
    entry: SeriesEntry;
    state: EntryState;
    owned: number;
    extras: number;
    releases: { productId: string; owned: number }[];
  }[];
  regular: ProgressCount;
  special: ProgressCount;
  products: { id: string; name: string; catalogNumberRaw: string | null }[];
  items: { id: string; productId: string; status: 'owned' | 'preordered' | 'wishlist'; name: string | null }[];
  paid: { currency: string; totalMinor: number; unknown: number };
}

export const STATE_COLORS: Record<EntryState, string> = {
  have: 'rtgreen',
  on_order: 'brass',
  wanted: 'blue',
  missing: 'gray',
};

// Under the series list key, so the list editor's save and merge refresh these too.
const overviewKey = (collectionId: string) => [collectionId, 'reference', 'series', 'overview'];
const detailKey = (collectionId: string, seriesId: string) => [collectionId, 'reference', 'series', 'detail', seriesId];

/** "#14 Ohio", "Ohio" when unnumbered (core's entryName). */
export const entryName = (e: { number: string | null; label: string }) =>
  e.number ? `#${e.number} ${e.label}` : e.label;

function useCanEdit(collectionId: string) {
  return useCollections(true).data?.find((c) => c.id === collectionId)?.role !== 'viewer';
}

/** "48 of 50" with a bar; nothing for a count with no places. */
function CountLine({ label, count }: { label: string; count: ProgressCount }) {
  const { t } = useTranslation('series');
  if (count.total === 0) return null;
  return (
    <Stack gap={2}>
      <Group justify="space-between" gap="xs">
        <Text size="sm" fw={500}>
          {label}
        </Text>
        <Text size="sm">{t('count.of', { have: count.have, total: count.total })}</Text>
      </Group>
      <Progress.Root size="sm" aria-hidden>
        <Progress.Section value={(count.have / count.total) * 100} color={STATE_COLORS.have} />
        <Progress.Section value={(count.onOrder / count.total) * 100} color={STATE_COLORS.on_order} />
        <Progress.Section value={(count.wanted / count.total) * 100} color={STATE_COLORS.wanted} />
      </Progress.Root>
      <Text size="xs" c="dimmed">
        {[
          count.onOrder ? t('count.onOrder', { count: count.onOrder }) : null,
          count.wanted ? t('count.wanted', { count: count.wanted }) : null,
          t('count.missing', { count: count.missing }),
          count.extras ? t('count.extras', { count: count.extras }) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>
    </Stack>
  );
}

export function SeriesListPage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('series');
  usePageTitle(t('title'));
  const canEdit = useCanEdit(collectionId);
  const [adding, setAdding] = useState(false);
  const [finding, setFinding] = useState(false);
  const settings = useSettings(collectionId);
  const makers = useReferenceList(collectionId, 'manufacturer', { hidden: true });
  const makerName = (id: string | null) => makers.data?.find((m) => m.id === id)?.name;
  const list = useQuery({
    queryKey: overviewKey(collectionId),
    queryFn: async () => (await api<{ series: SeriesOverview[] }>(inCollection(collectionId, '/series'))).series,
  });
  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <Title order={2}>{t('title')}</Title>
        <Group gap="xs">
          {/* Every series not hidden, as checklists to take to a show (PL2). */}
          <Button
            variant="default"
            leftSection={<IconPrinter size={16} />}
            component="a"
            href={inCollection(collectionId, '/export/series-checklists.pdf')}
            download
          >
            {t('print.all')}
          </Button>
          {canEdit && settings.data?.install.catalogLookup && (
            <Button variant="default" leftSection={<IconWorldSearch size={16} />} onClick={() => setFinding(true)}>
              {t('find.button')}
            </Button>
          )}
          {canEdit && (
            <Button leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>
              {t('add')}
            </Button>
          )}
        </Group>
      </Group>
      <Text c="dimmed" size="sm">
        {t('intro')}
      </Text>
      {list.isError && <LoadError error={list.error} retry={() => list.refetch()} />}
      {list.isPending && <Loading />}
      {list.data && list.data.length === 0 && (
        <Text size="sm" c="dimmed" py="lg" ta="center">
          {t('none')}
        </Text>
      )}
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
        {(list.data ?? []).map((s) => (
          <Card key={s.id} withBorder padding="md" component={Link} to={s.id}>
            <Stack gap="xs">
              <div>
                <Group gap="xs">
                  <Text fw={600}>{s.name}</Text>
                  {s.hidden && (
                    <Badge size="xs" variant="light" color="gray">
                      {t('hidden')}
                    </Badge>
                  )}
                </Group>
                {makerName(s.manufacturerId) && (
                  <Text size="xs" c="dimmed">
                    {makerName(s.manufacturerId)}
                  </Text>
                )}
              </div>
              {s.regular.total + s.special.total === 0 ? (
                <Text size="sm" c="dimmed">
                  {t('noPlaces')}
                </Text>
              ) : (
                <>
                  <CountLine label={t('count.mainRun')} count={s.regular} />
                  <CountLine label={t('count.specials')} count={s.special} />
                </>
              )}
            </Stack>
          </Card>
        ))}
      </SimpleGrid>
      {finding && <FindSeriesModal collectionId={collectionId} onClose={() => setFinding(false)} />}
      {adding && (
        <RefEntryModal
          collectionId={collectionId}
          kind="series"
          kindLabel={t('one')}
          entry={null}
          onClose={() => setAdding(false)}
        />
      )}
    </Stack>
  );
}

type Show = 'all' | 'missing' | 'have' | 'extras';

export function SeriesDetailPage() {
  const { collectionId = '', seriesId = '' } = useParams();
  const { t } = useTranslation('series');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canEdit = useCanEdit(collectionId);
  const makers = useReferenceList(collectionId, 'manufacturer', { hidden: true });
  const detail = useQuery({
    queryKey: detailKey(collectionId, seriesId),
    queryFn: () => api<SeriesDetail>(inCollection(collectionId, `/series/${seriesId}`)),
  });
  usePageTitle(detail.data?.series.name ?? (detail.isError ? t('title') : null));
  // The grid's filter is in the address (?show=missing), so a link or Back keeps it.
  const [params, setParams] = useSearchParams();
  const show: Show = (['missing', 'have', 'extras'] as const).find((s) => s === params.get('show')) ?? 'all';
  const setShow = (v: Show) => setParams(v === 'all' ? {} : { show: v }, { replace: true });
  const [dialog, setDialog] = useState<'edit' | 'merge' | 'paste' | 'new' | null>(null);
  const [openEntry, setOpenEntry] = useState<string | null>(null);

  if (detail.isError) return <LoadError error={detail.error} retry={() => detail.refetch()} />;
  if (!detail.data) return <Loading />;
  const d = detail.data;
  const maker = makers.data?.find((m) => m.id === d.series.manufacturerId)?.name;
  const shown = d.entries.filter(
    (e) =>
      show === 'all' ||
      (show === 'missing' && e.state !== 'have') ||
      (show === 'have' && e.state === 'have') ||
      (show === 'extras' && e.extras > 0),
  );
  const open = d.entries.find((e) => e.entry.id === openEntry);

  const trashSeries = async () => {
    try {
      await api(inCollection(collectionId, `/reference/series/${seriesId}`), { method: 'DELETE' });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'reference', 'series'] });
      notifications.show({ message: t('trashed', { name: d.series.name }) });
      navigate(`/c/${collectionId}/series`);
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('failed') });
    }
  };

  return (
    <Stack gap="md" pb="xl">
      <Anchor component={Link} to={`/c/${collectionId}/series`} size="sm">
        ← {t('title')}
      </Anchor>
      <Group justify="space-between" align="flex-start">
        <div>
          <Title order={2}>{d.series.name}</Title>
          {maker && (
            <Text size="sm" c="dimmed">
              {maker}
            </Text>
          )}
          {d.series.description && (
            <Text size="sm" mt={4} style={{ whiteSpace: 'pre-line' }}>
              {d.series.description}
            </Text>
          )}
        </div>
        <Group gap="xs">
          <Button
            variant="default"
            leftSection={<IconList size={16} />}
            component={Link}
            to={`/c/${collectionId}/items?series=${seriesId}`}
          >
            {t('showItems')}
          </Button>
          <Button
            variant="default"
            leftSection={<IconPrinter size={16} />}
            component="a"
            href={inCollection(collectionId, `/export/series-checklists.pdf?seriesId=${seriesId}`)}
            download
          >
            {t('print.one')}
          </Button>
          {canEdit && (
            <>
              <Button leftSection={<IconClipboardList size={16} />} onClick={() => setDialog('paste')}>
                {t('paste.button')}
              </Button>
              <Menu position="bottom-end">
                <Menu.Target>
                  <ActionIcon variant="default" size="lg" aria-label={t('moreFor', { name: d.series.name })}>
                    <IconDots size={16} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item leftSection={<IconPlus size={14} />} onClick={() => setDialog('new')}>
                    {t('entry.add')}
                  </Menu.Item>
                  <Menu.Item leftSection={<IconPencil size={14} />} onClick={() => setDialog('edit')}>
                    {t('edit')}
                  </Menu.Item>
                  <Menu.Item leftSection={<IconGitMerge size={14} />} onClick={() => setDialog('merge')}>
                    {t('merge')}
                  </Menu.Item>
                  <Menu.Item color="red" leftSection={<IconTrash size={14} />} onClick={trashSeries}>
                    {t('trash')}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </>
          )}
        </Group>
      </Group>

      <Paper withBorder p="md">
        <SimpleGrid cols={{ base: 1, sm: d.special.total > 0 ? 3 : 2 }}>
          <CountLine label={t('count.mainRun')} count={d.regular} />
          {d.special.total > 0 && <CountLine label={t('count.specials')} count={d.special} />}
          <Stack gap={2}>
            <Text size="sm" fw={500}>
              {t('paid')}
            </Text>
            <Text size="sm">{formatMoney(d.paid.totalMinor, d.paid.currency)}</Text>
            {d.paid.unknown > 0 && (
              <Text size="xs" c="dimmed">
                {t('paidUnknown', { count: d.paid.unknown })}
              </Text>
            )}
          </Stack>
        </SimpleGrid>
      </Paper>

      <SeriesCatalogCard collectionId={collectionId} seriesId={seriesId} seriesName={d.series.name} canEdit={canEdit} />

      {d.entries.length === 0 ? (
        <Alert color="gray" title={t('empty.title')}>
          {t('empty.body')}
        </Alert>
      ) : (
        <>
          <SegmentedControl
            value={show}
            onChange={(v) => setShow(v as Show)}
            data={[
              { value: 'all', label: t('show.all') },
              { value: 'missing', label: t('show.missing') },
              { value: 'have', label: t('show.have') },
              { value: 'extras', label: t('show.extras') },
            ]}
            aria-label={t('show.label')}
            style={{ alignSelf: 'flex-start' }}
          />
          <SimpleGrid cols={{ base: 2, xs: 3, sm: 4, md: 5, lg: 6 }} spacing="xs">
            {shown.map((e) => (
              <UnstyledButton
                key={e.entry.id}
                onClick={() => setOpenEntry(e.entry.id)}
                aria-label={t('entry.open', { name: entryName(e.entry), state: t(`state.${e.state}`) })}
              >
                <Paper
                  withBorder
                  p="xs"
                  h="100%"
                  style={{
                    borderLeft: `4px solid var(--mantine-color-${STATE_COLORS[e.state]}-filled)`,
                    opacity: e.state === 'missing' ? 0.85 : 1,
                  }}
                >
                  <Text fw={700} size="sm">
                    {e.entry.number ? `#${e.entry.number}` : '—'}
                  </Text>
                  <Text size="sm" lineClamp={2}>
                    {e.entry.label}
                  </Text>
                  <Group gap={4} mt={4}>
                    <Badge size="xs" variant="light" color={STATE_COLORS[e.state]}>
                      {t(`state.${e.state}`)}
                    </Badge>
                    {e.entry.kind === 'special' && (
                      <Badge size="xs" variant="outline" color="brass">
                        {t('special')}
                      </Badge>
                    )}
                    {e.extras > 0 && (
                      <Badge size="xs" variant="outline" color="gray">
                        {t('extrasBadge', { count: e.extras })}
                      </Badge>
                    )}
                  </Group>
                </Paper>
              </UnstyledButton>
            ))}
          </SimpleGrid>
        </>
      )}

      {dialog === 'edit' && (
        <RefEntryModal
          collectionId={collectionId}
          kind="series"
          kindLabel={t('one')}
          entry={d.series}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'merge' && (
        <MergeModal
          collectionId={collectionId}
          kind="series"
          entry={d.series}
          onMerged={() => navigate(`/c/${collectionId}/series`)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'paste' && (
        <PasteModal collectionId={collectionId} seriesId={seriesId} onClose={() => setDialog(null)} />
      )}
      {dialog === 'new' && (
        <EntryModal collectionId={collectionId} seriesId={seriesId} detail={d} onClose={() => setDialog(null)} />
      )}
      {open && (
        <EntryModal
          collectionId={collectionId}
          seriesId={seriesId}
          detail={d}
          entry={open}
          canEdit={canEdit}
          onClose={() => setOpenEntry(null)}
        />
      )}
    </Stack>
  );
}

function PasteModal({
  collectionId,
  seriesId,
  onClose,
}: {
  collectionId: string;
  seriesId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('series');
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [special, setSpecial] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [debounced] = useDebouncedValue(text, 300);
  const body = (dryRun: boolean) => ({
    text: dryRun ? debounced : text,
    kind: special ? 'special' : 'regular',
    note: special && note.trim() ? note.trim() : null,
    dryRun,
  });
  type Result = {
    added: string[];
    skipped: { line: number; text: string; entry: string }[];
    problems: { line: number; text: string; reason: 'label_missing' | 'number_too_long' | 'label_too_long' }[];
  };
  const preview = useQuery({
    queryKey: [collectionId, 'series-paste', seriesId, debounced],
    queryFn: () =>
      api<Result>(inCollection(collectionId, `/series/${seriesId}/entries/paste`), {
        method: 'POST',
        body: body(true),
      }),
    enabled: debounced.trim() !== '',
    // Always asked afresh: the series changes as places are added (here or anywhere else).
    staleTime: 0,
    gcTime: 0,
  });
  const add = async () => {
    setBusy(true);
    try {
      const done = await api<Result>(inCollection(collectionId, `/series/${seriesId}/entries/paste`), {
        method: 'POST',
        body: body(false),
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'reference', 'series'] });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'series-paste', seriesId] });
      notifications.show({ message: t('paste.added', { count: done.added.length }) });
      onClose();
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('failed') });
    } finally {
      setBusy(false);
    }
  };
  const p = debounced.trim() && !preview.isError ? preview.data : undefined;
  return (
    <Modal opened onClose={onClose} title={t('paste.title')} size="lg">
      <Stack gap="sm">
        <Text size="sm">{t('paste.intro')}</Text>
        <Textarea
          label={t('paste.label')}
          description={t('paste.hint')}
          autosize
          minRows={6}
          maxRows={16}
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          data-autofocus
        />
        <Switch
          label={t('entry.special')}
          description={t('entry.specialHint')}
          checked={special}
          onChange={(e) => setSpecial(e.currentTarget.checked)}
        />
        {special && (
          <TextInput
            label={t('entry.note')}
            placeholder={t('entry.notePlaceholder')}
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.currentTarget.value)}
          />
        )}
        {debounced.trim() && preview.isError && (
          <Alert color="red" title={t('paste.previewFailed')}>
            {preview.error instanceof ApiError ? preview.error.message : t('failed')}
          </Alert>
        )}
        {p && (
          <Stack gap={4} aria-live="polite">
            <Text size="sm" fw={500}>
              {t('paste.willAdd', { count: p.added.length })}
            </Text>
            {p.added.length > 0 && (
              <Text size="xs" c="dimmed" lineClamp={4}>
                {p.added.join(', ')}
              </Text>
            )}
            {p.skipped.map((s) => (
              <Text key={`s${s.line}`} size="xs" c="dimmed">
                {t('paste.skipped', { line: s.line, text: s.text, entry: s.entry })}
              </Text>
            ))}
            {p.problems.map((s) => (
              <Text key={`p${s.line}`} size="xs" c="red">
                {t(`paste.problem.${s.reason}`, { line: s.line, text: s.text })}
              </Text>
            ))}
          </Stack>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button onClick={add} loading={busy} disabled={!p || p.added.length === 0 || text !== debounced}>
            {t('paste.add', { count: p?.added.length ?? 0 })}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** One place: edit it (or add a new one), its releases and items, add a car you have. */
function EntryModal({
  collectionId,
  seriesId,
  detail,
  entry,
  canEdit = true,
  onClose,
}: {
  collectionId: string;
  seriesId: string;
  detail: SeriesDetail;
  entry?: SeriesDetail['entries'][number];
  canEdit?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation('series');
  const queryClient = useQueryClient();
  const e = entry?.entry;
  const [number, setNumber] = useState(e?.number ?? '');
  const [label, setLabel] = useState(e?.label ?? '');
  const [special, setSpecial] = useState(e?.kind === 'special');
  const [note, setNote] = useState(e?.note ?? '');
  // The version the form's values came from: a refetch while it's open mustn't let Save
  // overwrite someone else's newer change with these older values (Codex review of b1c7657).
  const [version] = useState(e?.version);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: [collectionId] });
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await refresh();
      if (done) notifications.show({ message: done });
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('failed'));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const values = {
    number: number.trim() || null,
    label: label.trim(),
    kind: special ? 'special' : 'regular',
    note: special && note.trim() ? note.trim() : null,
  };
  const save = async () => {
    if (!values.label) {
      setError(t('entry.needLabel'));
      return;
    }
    const ok = await run(() =>
      e
        ? api(inCollection(collectionId, `/series-entries/${e.id}`), {
            method: 'PATCH',
            body: { ...values, version },
          })
        : api(inCollection(collectionId, `/series/${seriesId}/entries`), { method: 'POST', body: values }),
    );
    if (ok) onClose();
  };
  const productName = (id: string) => {
    const p = detail.products.find((x) => x.id === id);
    return p ? (p.catalogNumberRaw ? `${p.name} (${p.catalogNumberRaw})` : p.name) : '?';
  };
  const items = e ? detail.items.filter((i) => e.productIds.includes(i.productId)) : [];
  return (
    <Modal opened onClose={onClose} title={e ? entryName(e) : t('entry.add')} size="lg">
      <Stack gap="sm">
        {entry && (
          <Group gap={6}>
            <Badge variant="light" color={STATE_COLORS[entry.state]}>
              {t(`state.${entry.state}`)}
            </Badge>
            {entry.extras > 0 && (
              <Badge variant="outline" color="gray">
                {t('extrasBadge', { count: entry.extras })}
              </Badge>
            )}
          </Group>
        )}
        {e?.kind === 'special' && e.note && <Text size="sm">{e.note}</Text>}
        {canEdit && (
          <>
            <Group grow align="flex-start">
              <TextInput
                label={t('entry.number')}
                description={t('entry.numberHint')}
                value={number}
                maxLength={20}
                onChange={(ev) => setNumber(ev.currentTarget.value)}
                style={{ maxWidth: 160 }}
                data-autofocus={!e}
              />
              <TextInput
                label={t('entry.label')}
                description={t('entry.labelHint')}
                value={label}
                maxLength={120}
                onChange={(ev) => setLabel(ev.currentTarget.value)}
                required
              />
            </Group>
            <Switch
              label={t('entry.special')}
              description={t('entry.specialHint')}
              checked={special}
              onChange={(ev) => setSpecial(ev.currentTarget.checked)}
            />
            {special && (
              <TextInput
                label={t('entry.note')}
                placeholder={t('entry.notePlaceholder')}
                value={note}
                maxLength={200}
                onChange={(ev) => setNote(ev.currentTarget.value)}
              />
            )}
          </>
        )}

        {e && (
          <Stack gap={4}>
            <Text size="sm" fw={600}>
              {t('entry.releases')}
            </Text>
            {e.productIds.length === 0 && (
              <Text size="sm" c="dimmed">
                {t('entry.noReleases')}
              </Text>
            )}
            {entry?.releases.map((r) => (
              <Group key={r.productId} justify="space-between" wrap="nowrap">
                <Text size="sm">
                  {productName(r.productId)}
                  <Text span size="xs" c="dimmed">
                    {' · '}
                    {t('entry.youOwn', { count: r.owned })}
                  </Text>
                </Text>
                {canEdit && (
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    aria-label={t('entry.unlink', { name: productName(r.productId) })}
                    onClick={() =>
                      run(
                        () =>
                          api(inCollection(collectionId, `/series-entries/${e.id}/products/${r.productId}`), {
                            method: 'DELETE',
                          }),
                        t('entry.unlinked'),
                      )
                    }
                  >
                    <IconUnlink size={16} />
                  </ActionIcon>
                )}
              </Group>
            ))}
            {items.length > 0 && (
              <>
                <Text size="sm" fw={600} mt="xs">
                  {t('entry.items')}
                </Text>
                {items.map((i) => (
                  <Group key={i.id} gap="xs">
                    <Anchor component={Link} to={`/c/${collectionId}/items/${i.id}`} size="sm">
                      {i.name ?? productName(i.productId)}
                    </Anchor>
                    <Badge size="xs" variant="light" color="gray">
                      {STATUS_LABELS[i.status]}
                    </Badge>
                  </Group>
                ))}
              </>
            )}
            {canEdit && (
              <CarPicker
                collectionId={collectionId}
                exclude={e.productIds}
                onPick={(productId) =>
                  run(
                    () =>
                      api(inCollection(collectionId, `/series-entries/${e.id}/products`), {
                        method: 'POST',
                        body: { productId },
                      }),
                    t('entry.linked'),
                  )
                }
              />
            )}
          </Stack>
        )}

        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
        {canEdit && (
          <Group justify="space-between">
            {e ? (
              <Button
                variant="subtle"
                color="red"
                leftSection={<IconTrash size={14} />}
                loading={busy}
                onClick={async () => {
                  const ok = await run(
                    () => api(inCollection(collectionId, `/series-entries/${e.id}`), { method: 'DELETE' }),
                    t('entry.trashed', { name: entryName(e) }),
                  );
                  if (ok) onClose();
                }}
              >
                {t('entry.trash')}
              </Button>
            ) : (
              <span />
            )}
            <Group gap="xs">
              <Button variant="default" onClick={onClose}>
                {t('cancel')}
              </Button>
              <Button onClick={save} loading={busy}>
                {t('save')}
              </Button>
            </Group>
          </Group>
        )}
      </Stack>
    </Modal>
  );
}

/** Finds one of your items by name or number and links its catalog entry to the place. */
function CarPicker({
  collectionId,
  exclude,
  onPick,
}: {
  collectionId: string;
  exclude: string[];
  onPick: (productId: string) => void;
}) {
  const { t } = useTranslation('series');
  const [search, setSearch] = useState('');
  const [q] = useDebouncedValue(search, 250);
  const found = useQuery({
    queryKey: [collectionId, 'items', 'series-pick', q],
    queryFn: async () =>
      (
        await api<{ items: ItemSummary[] }>(
          inCollection(collectionId, `/items?${new URLSearchParams({ view: 'summary', q, limit: '20' })}`),
        )
      ).items,
    enabled: q.trim().length >= 2,
  });
  const seen = new Set<string>(exclude);
  const options = (found.data ?? []).flatMap((i) => {
    if (!i.productId || seen.has(i.productId)) return [];
    seen.add(i.productId);
    const name = i.displayName ?? i.productName ?? '?';
    return [{ value: i.productId, label: i.catalogNumber ? `${name} (${i.catalogNumber})` : name }];
  });
  return (
    <Select
      mt="xs"
      label={t('entry.addCar')}
      description={t('entry.addCarHint')}
      placeholder={t('entry.addCarPlaceholder')}
      leftSection={<IconLink size={14} />}
      searchable
      searchValue={search}
      onSearchChange={setSearch}
      data={options}
      value={null}
      filter={({ options }) => options}
      nothingFoundMessage={q.trim().length >= 2 && found.isSuccess ? t('entry.noCars') : undefined}
      onChange={(v) => {
        if (v) {
          onPick(v);
          setSearch('');
        }
      }}
    />
  );
}
