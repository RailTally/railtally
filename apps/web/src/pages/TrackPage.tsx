// Track screen (roadmap 1.20): every lot with its counts per bucket, and quick actions for
// the common moves ("bought 2 packs", "opened a pack", "installed 3 pieces"). Counts always
// come from the movement ledger in core; this screen only records movements.

import {
  Anchor,
  Badge,
  Button,
  Drawer,
  Group,
  NumberInput,
  Paper,
  ScrollArea,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconPlus } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { InputGuard, MoneyInput, useInputGuard } from '../components/inputs.tsx';
import { Loading } from '../components/Loading.tsx';
import { ReferenceSelect } from '../components/ReferenceSelect.tsx';
import i18n, { labelMap } from '../i18n/index.ts';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { todayLocal } from '../lib/dates.ts';
import { STATUS_LABELS } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { useItemSummaries, useSettings } from '../lib/queries.ts';
import { uuidv7 } from '../lib/uuid.ts';

type Bucket = 'sealed' | 'used_pack' | 'loose' | 'on_layout';

interface LotSummary {
  itemId: string;
  name: string | null;
  catalogNumber: string | null;
  piecesPerPack: number;
  /** Counted in whole packs (its entry lists what a pack holds). */
  varietyPack: boolean;
  buckets: Record<Bucket, number>;
  forSalePieces: number;
  totalPieces: number;
}

interface Movement {
  id: string;
  occurredOn: string;
  fromBucket: Bucket | null;
  toBucket: Bucket | null;
  fromFlag: string;
  toFlag: string;
  pieces: number;
  reason: string;
  note: string | null;
  createdAt: number;
}

interface LotView {
  /** A price paid typed before counted track lost its own price (§13 2026-12-11): shown read-only. */
  item: { pricePaidMinor: number | null; pricePaidCurrency: string | null; acquiredOn: string | null };
  piecesPerPack: number;
  varietyPack: boolean;
  balance: { bucket: Bucket; flag: string; pieces: number; packs: number; extraPieces: number }[];
  totalPieces: number;
  movements: Movement[];
}

const BUCKETS = ['sealed', 'used_pack', 'loose', 'on_layout'] as const satisfies readonly Bucket[];
const BUCKET_LABELS: Record<Bucket, string> = labelMap('track:bucket', BUCKETS);
const BUCKET_LOWER: Record<Bucket, string> = labelMap('track:bucketLower', BUCKETS);
const REASON_LABELS = labelMap('track:reason', [
  'purchase',
  'open_pack',
  'install',
  'remove',
  'sell',
  'flag',
  'unflag',
  'damage',
  'count_correction',
  'import',
]) as Record<string, string>;

/**
 * "8 pcs" or "2 packs" or "2 packs + 1". A variety pack always reads in packs, of its stored size
 * (1 now; an older one may have kept another: review of 23b8aec).
 */
export function piecesText(pieces: number, perPack: number, asPacks: boolean, varietyPack = false): string {
  if (pieces === 0) return '—';
  if (!varietyPack && (!asPacks || perPack <= 1)) return i18n.t('track:pieces', { count: pieces });
  const size = Math.max(perPack, 1);
  const packs = Math.floor(pieces / size);
  const extra = pieces % size;
  return extra ? i18n.t('track:packsExtra', { count: packs, extra }) : i18n.t('track:packs', { count: packs });
}

export function TrackPage() {
  const { collectionId = '' } = useParams();
  const { t } = useTranslation('track');
  usePageTitle(t('title'));
  const [open, setOpen] = useState<LotSummary | null>(null);
  const lots = useQuery({
    queryKey: [collectionId, 'track'],
    queryFn: async () => (await api<{ lots: LotSummary[] }>(inCollection(collectionId, '/track'))).lots,
  });

  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <Title order={2}>{t('title')}</Title>
        <Button
          leftSection={<IconPlus size={16} />}
          component={Link}
          to={`/c/${collectionId}/items/new?category=track`}
        >
          {t('add')}
        </Button>
      </Group>
      <Text c="dimmed" size="sm">
        {t('intro')}
      </Text>
      {lots.isPending && <Loading />}
      {lots.data && lots.data.length === 0 && (
        <Stack align="center" py="xl" gap={6}>
          <Text fw={500}>{t('none')}</Text>
          <Text c="dimmed" size="sm">
            {t('noneHint')}
          </Text>
        </Stack>
      )}
      {lots.data && lots.data.length > 0 && (
        <ScrollArea type="auto">
          <Table miw={720}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('piece')}</Table.Th>
                {BUCKETS.map((b) => (
                  <Table.Th key={b}>{BUCKET_LABELS[b]}</Table.Th>
                ))}
                <Table.Th>{t('total')}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {lots.data.map((l) => (
                <Table.Tr key={l.itemId} onClick={() => setOpen(l)} style={{ cursor: 'pointer' }}>
                  <Table.Td>
                    {/* A real button, so the lot opens by keyboard too (WD-6); the row click stays. */}
                    <Anchor
                      component="button"
                      type="button"
                      size="sm"
                      fw={500}
                      ta="left"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen(l);
                      }}
                    >
                      {l.name ?? t('unnamed')}
                    </Anchor>
                    <Text size="xs" c="dimmed">
                      {[l.catalogNumber, l.piecesPerPack > 1 ? t('perPack', { count: l.piecesPerPack }) : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </Table.Td>
                  {BUCKETS.map((b) => (
                    <Table.Td key={b}>
                      {piecesText(l.buckets[b], l.piecesPerPack, b === 'sealed' || b === 'used_pack', l.varietyPack)}
                    </Table.Td>
                  ))}
                  <Table.Td>
                    {piecesText(l.totalPieces, l.piecesPerPack, false, l.varietyPack)}
                    {l.forSalePieces > 0 && (
                      <Badge ml={6} size="xs" color="brass" variant="light">
                        {/* With its unit, worded like the total (packs for a variety pack, reviews of
                            bdeb4c5 and 84c8a2b). */}
                        {t('forSaleAmount', {
                          amount: piecesText(l.forSalePieces, l.piecesPerPack, false, l.varietyPack),
                        })}
                      </Badge>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      )}
      <Drawer
        opened={open !== null}
        onClose={() => setOpen(null)}
        position="right"
        size="md"
        title={open?.name ?? t('title')}
      >
        {/* Keyed by lot: another lot is a new panel, with its own request id (R2). */}
        {open && <LotPanel key={open.itemId} collectionId={collectionId} lot={open} />}
      </Drawer>
      <SingleTrack collectionId={collectionId} />
    </Stack>
  );
}

type Action = 'buy' | 'open' | 'install' | 'remove' | 'sell';

function LotPanel({ collectionId, lot }: { collectionId: string; lot: LotSummary }) {
  const { t } = useTranslation('track');
  const guard = useInputGuard();
  const queryClient = useQueryClient();
  const view = useQuery({
    queryKey: [collectionId, 'track', lot.itemId],
    queryFn: () => api<LotView>(inCollection(collectionId, `/items/${lot.itemId}/track`)),
  });
  const [action, setAction] = useState<Action>('install');
  const [count, setCount] = useState<number | string>(1);
  const [day, setDay] = useState(todayLocal());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  /** One id per action until it's recorded: a retry after a lost reply doesn't count it twice (W12). */
  const requestId = useRef(uuidv7());
  const [undoOpen, setUndoOpen] = useState(false);
  // Selling with a price makes a sale order (decided 2026-11-27); without one it only counts.
  const settings = useSettings(collectionId);
  const currency = settings.data?.collection.baseCurrency ?? 'USD';
  const [price, setPrice] = useState<number | null>(null);
  const [fees, setFees] = useState<number | null>(null);
  const [buyer, setBuyer] = useState<string | null>(null);
  // Bought: sealed packs, or loose pieces (a show lot); with a price it makes a purchase order (T4).
  const [buyLoose, setBuyLoose] = useState(false);
  const ppp = view.data?.piecesPerPack ?? lot.piecesPerPack;
  // The entry Undo would remove: the most recently recorded one (not the latest date).
  const lastRecorded = view.data?.movements.reduce<Movement | null>(
    (best, m) =>
      !best || m.createdAt > best.createdAt || (m.createdAt === best.createdAt && m.id > best.id) ? m : best,
    null,
  );
  const describe = (m: Movement) =>
    t('describe', {
      reason: REASON_LABELS[m.reason] ?? m.reason,
      pieces: t('pieces', { count: m.pieces }),
      date: m.occurredOn,
    });
  const undo = async () => {
    setBusy(true);
    try {
      await api(inCollection(collectionId, `/items/${lot.itemId}/track/undo`), { method: 'POST' });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'track'] });
      notifications.show({ message: t('undone') });
      setUndoOpen(false);
    } catch (err) {
      setUndoOpen(false);
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('failed') });
    } finally {
      setBusy(false);
    }
  };
  const inPacks = (action === 'buy' && !buyLoose) || action === 'open';

  const submit = async () => {
    if (guard.blocked()) return;
    const n = Number(count);
    if (!Number.isInteger(n) || n < 1) {
      notifications.show({ color: 'red', message: t('wholeNumber') });
      return;
    }
    const base = { occurredOn: day, ...(note.trim() ? { note: note.trim() } : {}) };
    const bodies: Record<Action, [string, Record<string, unknown>]> = {
      buy: [
        'movements',
        buyLoose
          ? { ...base, to: { bucket: 'loose' }, pieces: n, reason: 'purchase' }
          : { ...base, to: { bucket: 'sealed' }, packs: n, reason: 'purchase' },
      ],
      open: ['open', { occurredOn: day, packs: n }],
      install: [
        'movements',
        { ...base, from: { bucket: 'loose' }, to: { bucket: 'on_layout' }, pieces: n, reason: 'install' },
      ],
      remove: [
        'movements',
        { ...base, from: { bucket: 'on_layout' }, to: { bucket: 'loose' }, pieces: n, reason: 'remove' },
      ],
      sell: ['movements', { ...base, from: { bucket: 'loose' }, pieces: n, reason: 'sell' }],
    };
    const sale = action === 'sell' && price !== null;
    const purchase = action === 'buy' && price !== null;
    const [path, body]: [string, Record<string, unknown>] = purchase
      ? [
          'buy',
          {
            occurredOn: day,
            ...(buyLoose ? { pieces: n } : { packs: n }),
            priceMinor: price,
            retailerId: buyer,
            ...(note.trim() ? { notes: note.trim() } : {}),
          },
        ]
      : sale
        ? [
            'sell',
            {
              occurredOn: day,
              pieces: n,
              priceMinor: price,
              feesMinor: fees ?? 0,
              retailerId: buyer,
              ...(note.trim() ? { notes: note.trim() } : {}),
            },
          ]
        : bodies[action];
    setBusy(true);
    try {
      const result = await api<{ lines?: { gainMinor: number | null }[] }>(
        inCollection(collectionId, `/items/${lot.itemId}/track/${path}`),
        { method: 'POST', body, requestId: requestId.current },
      );
      requestId.current = uuidv7(); // the next action is a new one
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'track'] });
      if (sale || purchase) await queryClient.invalidateQueries({ queryKey: [collectionId, 'orders'] });
      const gain = sale ? result.lines?.[0]?.gainMinor : undefined;
      notifications.show({
        message: purchase
          ? t('boughtOrder')
          : sale
            ? gain == null
              ? t('saleNoGain')
              : t(gain >= 0 ? 'saleGain' : 'saleLoss', { amount: formatMoney(Math.abs(gain), currency) })
            : t('recorded'),
      });
      setNote('');
      setPrice(null);
      setFees(null);
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('failed') });
      // The first try went through (its reply was lost) and what was asked changed since: that
      // id is used up. Show the counts as they are now and start a new action (R2).
      if (err instanceof ApiError && err.details.alreadySaved === true) {
        requestId.current = uuidv7();
        await queryClient.invalidateQueries({ queryKey: [collectionId, 'track'] });
        if (typeof err.details.firstId === 'string')
          await queryClient.invalidateQueries({ queryKey: [collectionId, 'orders'] });
      }
    } finally {
      setBusy(false);
    }
  };

  if (!view.data) return <Loading />;
  return (
    <InputGuard value={guard}>
      <Stack>
        <SimpleGrid cols={2} spacing="xs">
          {BUCKETS.map((b) => {
            const pieces = view.data.balance.filter((x) => x.bucket === b).reduce((a, x) => a + x.pieces, 0);
            return (
              <Paper key={b} withBorder p="xs">
                <Text size="xs" c="dimmed">
                  {BUCKET_LABELS[b]}
                </Text>
                <Text fw={600}>
                  {piecesText(pieces, ppp, b === 'sealed' || b === 'used_pack', view.data.varietyPack)}
                </Text>
              </Paper>
            );
          })}
        </SimpleGrid>
        {view.data.item.pricePaidMinor !== null && view.data.item.pricePaidCurrency && (
          <Text size="xs" c="dimmed">
            {t('costBefore', {
              amount: formatMoney(view.data.item.pricePaidMinor, view.data.item.pricePaidCurrency),
            })}
          </Text>
        )}

        <Paper withBorder p="sm">
          <Stack gap="xs">
            <Text fw={500} size="sm">
              {t('record')}
            </Text>
            <SegmentedControl
              aria-label={t('record')}
              size="xs"
              fullWidth
              value={action}
              onChange={(v) => setAction(v as Action)}
              data={[
                { value: 'buy', label: t('action.buy') },
                { value: 'open', label: t('action.open') },
                { value: 'install', label: t('action.install') },
                { value: 'remove', label: t('action.remove') },
                { value: 'sell', label: t('action.sell') },
              ]}
            />
            <Group grow align="flex-end">
              <NumberInput
                label={inPacks ? t('packsLabel') : t('piecesLabel')}
                min={1}
                value={count}
                onChange={setCount}
                allowDecimal={false}
              />
              <TextInput label={t('date')} type="date" value={day} onChange={(e) => setDay(e.currentTarget.value)} />
            </Group>
            {action === 'buy' && (
              <>
                <SegmentedControl
                  aria-label={t('buyAs.label')}
                  size="xs"
                  value={buyLoose ? 'loose' : 'packs'}
                  onChange={(v) => setBuyLoose(v === 'loose')}
                  data={[
                    { value: 'packs', label: t('buyAs.packs') },
                    { value: 'loose', label: t('buyAs.loose') },
                  ]}
                />
                <ReferenceSelect
                  collectionId={collectionId}
                  kind="retailer"
                  label={t('boughtFrom')}
                  placeholder={t('optional')}
                  value={buyer}
                  onChange={setBuyer}
                />
                <MoneyInput
                  label={t('pricePaid')}
                  placeholder={t('optional')}
                  currency={currency}
                  value={price === null ? null : { amountMinor: price, currency }}
                  onChange={(v) => setPrice(v?.amountMinor ?? null)}
                />
              </>
            )}
            {action === 'sell' && (
              <>
                <ReferenceSelect
                  collectionId={collectionId}
                  kind="retailer"
                  label={t('soldTo')}
                  placeholder={t('optional')}
                  value={buyer}
                  onChange={setBuyer}
                />
                <Group grow align="flex-end">
                  <MoneyInput
                    label={t('price')}
                    placeholder={t('optional')}
                    currency={currency}
                    value={price === null ? null : { amountMinor: price, currency }}
                    onChange={(v) => setPrice(v?.amountMinor ?? null)}
                  />
                  <MoneyInput
                    label={t('fees')}
                    placeholder={t('optional')}
                    currency={currency}
                    value={fees === null ? null : { amountMinor: fees, currency }}
                    onChange={(v) => setFees(v?.amountMinor ?? null)}
                  />
                </Group>
              </>
            )}
            <TextInput
              label={t('note')}
              placeholder={t('notePlaceholder')}
              value={note}
              onChange={(e) => setNote(e.currentTarget.value)}
              disabled={action === 'open'}
            />
            <Text size="xs" c="dimmed">
              {action === 'buy' &&
                (buyLoose
                  ? t(price === null ? 'hint.buyLoose' : 'hint.buyLooseOrder')
                  : t(price === null ? 'hint.buy' : 'hint.buyOrder', { count: Number(count) * ppp || 0 }))}
              {action === 'open' && t('hint.open')}
              {action === 'install' && t('hint.install')}
              {action === 'remove' && t('hint.remove')}
              {action === 'sell' && (price === null ? t('hint.sellCount') : t('hint.sellSale'))}
            </Text>
            <Button onClick={submit} loading={busy}>
              {t('record')}
            </Button>
          </Stack>
        </Paper>

        <Group justify="space-between">
          <Text fw={500} size="sm">
            {t('history')}
          </Text>
          {lastRecorded && (
            <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setUndoOpen(true)}>
              {t('undoLast')}
            </Button>
          )}
        </Group>
        {undoOpen && lastRecorded && (
          // Inline, not a pop-up: this panel is already a drawer, and a modal on top of it misbehaves.
          <Paper withBorder p="sm" bg="var(--mantine-color-default-hover)">
            <Text size="sm">
              {t('undoBody', {
                what: lastRecorded.note
                  ? t('undoNote', { what: describe(lastRecorded), note: lastRecorded.note })
                  : describe(lastRecorded),
              })}
            </Text>
            <Group justify="flex-end" gap="xs" mt="xs">
              <Button size="xs" variant="default" onClick={() => setUndoOpen(false)}>
                {t('cancel')}
              </Button>
              <Button size="xs" loading={busy} onClick={undo}>
                {t('undo')}
              </Button>
            </Group>
          </Paper>
        )}
        {view.data.movements.length === 0 && (
          <Text size="sm" c="dimmed">
            {t('noMovements')}
          </Text>
        )}
        <Stack gap={4}>
          {[...view.data.movements].reverse().map((m) => (
            <Group key={m.id} justify="space-between" wrap="nowrap">
              <Text size="sm">
                {REASON_LABELS[m.reason] ?? m.reason} {t('pieces', { count: m.pieces })}
                <Text span c="dimmed" size="xs">
                  {' '}
                  {t('move', {
                    from: m.fromBucket ? BUCKET_LOWER[m.fromBucket] : t('in'),
                    to: m.toBucket ? BUCKET_LOWER[m.toBucket] : t('out'),
                  })}
                  {m.note ? ` · ${m.note}` : ''}
                </Text>
              </Text>
              <Text size="xs" c="dimmed">
                {m.occurredOn}
              </Text>
            </Group>
          ))}
        </Stack>
      </Stack>
    </InputGuard>
  );
}

/** Track kept as single items (a turnout with its own serial, a bridge): not counted in pieces. */
function SingleTrack({ collectionId }: { collectionId: string }) {
  const { t } = useTranslation('track');
  const navigate = useNavigate();
  const items = useItemSummaries(collectionId, { statuses: ['owned', 'preordered', 'wishlist'], category: 'track' });
  const singles = (items.data ?? []).filter((i) => i.trackingMode === 'unit' && i.role === 'normal');
  if (singles.length === 0) return null;
  return (
    <>
      <Title order={4} mt="md">
        {t('oneByOne')}
      </Title>
      <Table highlightOnHover>
        <Table.Tbody>
          {singles.map((i) => (
            <Table.Tr
              key={i.id}
              onClick={() => navigate(`/c/${collectionId}/items/${i.id}`)}
              style={{ cursor: 'pointer' }}
            >
              <Table.Td>
                <Text size="sm" fw={500}>
                  {i.displayName ?? t('unnamed')}
                </Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm" c="dimmed">
                  {[i.manufacturerName, i.catalogNumber].filter(Boolean).join(' · ')}
                </Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm">{STATUS_LABELS[i.status]}</Text>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </>
  );
}
