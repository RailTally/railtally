// Track screen (roadmap 1.20): every lot with its counts per bucket, and quick actions for
// the common moves ("bought 2 packs", "opened a pack", "installed 3 pieces"). Counts always
// come from the movement ledger in core; this screen only records movements.

import {
  Badge,
  Button,
  Drawer,
  Group,
  Loader,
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
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { MoneyInput } from '../components/inputs.tsx';
import { ReferenceSelect } from '../components/ReferenceSelect.tsx';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { todayLocal } from '../lib/dates.ts';
import { STATUS_LABELS } from '../lib/labels.ts';
import { formatMoney } from '../lib/money.ts';
import { useItemSummaries, useSettings } from '../lib/queries.ts';

type Bucket = 'sealed' | 'used_pack' | 'loose' | 'on_layout';

interface LotSummary {
  itemId: string;
  name: string | null;
  catalogNumber: string | null;
  piecesPerPack: number;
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
  piecesPerPack: number;
  balance: { bucket: Bucket; flag: string; pieces: number; packs: number; extraPieces: number }[];
  totalPieces: number;
  movements: Movement[];
}

const BUCKET_LABELS: Record<Bucket, string> = {
  sealed: 'Sealed packs',
  used_pack: 'Opened packs',
  loose: 'Loose',
  on_layout: 'On the layout',
};

const REASON_LABELS: Record<string, string> = {
  purchase: 'Bought',
  open_pack: 'Opened',
  install: 'Installed',
  remove: 'Taken up',
  sell: 'Sold',
  flag: 'Marked',
  unflag: 'Unmarked',
  damage: 'Damaged',
  count_correction: 'Count corrected',
  import: 'Imported',
};

/** "8 pcs" or "2 packs" or "2 packs + 1" */
export function piecesText(pieces: number, perPack: number, asPacks: boolean): string {
  if (pieces === 0) return '—';
  if (!asPacks || perPack <= 1) return `${pieces} pc${pieces === 1 ? '' : 's'}`;
  const packs = Math.floor(pieces / perPack);
  const extra = pieces % perPack;
  return `${packs} pack${packs === 1 ? '' : 's'}${extra ? ` + ${extra}` : ''}`;
}

export function TrackPage() {
  const { collectionId = '' } = useParams();
  const [open, setOpen] = useState<LotSummary | null>(null);
  const lots = useQuery({
    queryKey: [collectionId, 'track'],
    queryFn: async () => (await api<{ lots: LotSummary[] }>(inCollection(collectionId, '/track'))).lots,
  });

  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <Title order={2}>Track</Title>
        <Button
          leftSection={<IconPlus size={16} />}
          component={Link}
          to={`/c/${collectionId}/items/new?category=track`}
        >
          Add track
        </Button>
      </Group>
      <Text c="dimmed" size="sm">
        Sectional track counted in pieces. Pick a row to record what happened.
      </Text>
      {lots.isPending && <Loader />}
      {lots.data && lots.data.length === 0 && (
        <Stack align="center" py="xl" gap={6}>
          <Text fw={500}>No track yet</Text>
          <Text c="dimmed" size="sm">
            Add a track piece (e.g. a 248 mm straight) and count it in pieces.
          </Text>
        </Stack>
      )}
      {lots.data && lots.data.length > 0 && (
        <ScrollArea type="auto">
          <Table miw={720}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Piece</Table.Th>
                {(Object.keys(BUCKET_LABELS) as Bucket[]).map((b) => (
                  <Table.Th key={b}>{BUCKET_LABELS[b]}</Table.Th>
                ))}
                <Table.Th>Total</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {lots.data.map((l) => (
                <Table.Tr key={l.itemId} onClick={() => setOpen(l)} style={{ cursor: 'pointer' }}>
                  <Table.Td>
                    <Text size="sm" fw={500}>
                      {l.name ?? 'Unnamed track'}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {[l.catalogNumber, l.piecesPerPack > 1 ? `${l.piecesPerPack} per pack` : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </Table.Td>
                  {(Object.keys(BUCKET_LABELS) as Bucket[]).map((b) => (
                    <Table.Td key={b}>
                      {piecesText(l.buckets[b], l.piecesPerPack, b === 'sealed' || b === 'used_pack')}
                    </Table.Td>
                  ))}
                  <Table.Td>
                    {piecesText(l.totalPieces, 1, false)}
                    {l.forSalePieces > 0 && (
                      <Badge ml={6} size="xs" color="brass" variant="light">
                        {l.forSalePieces} for sale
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
        title={open?.name ?? 'Track'}
      >
        {open && <LotPanel collectionId={collectionId} lot={open} />}
      </Drawer>
      <SingleTrack collectionId={collectionId} />
    </Stack>
  );
}

type Action = 'buy' | 'open' | 'install' | 'remove' | 'sell';

function LotPanel({ collectionId, lot }: { collectionId: string; lot: LotSummary }) {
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
  const [undoOpen, setUndoOpen] = useState(false);
  // Selling with a price makes a sale order (decided 2026-11-27); without one it only counts.
  const settings = useSettings(collectionId);
  const currency = settings.data?.collection.baseCurrency ?? 'USD';
  const [price, setPrice] = useState<number | null>(null);
  const [fees, setFees] = useState<number | null>(null);
  const [buyer, setBuyer] = useState<string | null>(null);
  const ppp = view.data?.piecesPerPack ?? lot.piecesPerPack;
  // The entry Undo would remove: the most recently recorded one (not the latest date).
  const lastRecorded = view.data?.movements.reduce<Movement | null>(
    (best, m) =>
      !best || m.createdAt > best.createdAt || (m.createdAt === best.createdAt && m.id > best.id) ? m : best,
    null,
  );
  const describe = (m: Movement) =>
    `${REASON_LABELS[m.reason] ?? m.reason} ${m.pieces} pc${m.pieces === 1 ? '' : 's'} on ${m.occurredOn}`;
  const undo = async () => {
    setBusy(true);
    try {
      await api(inCollection(collectionId, `/items/${lot.itemId}/track/undo`), { method: 'POST' });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'track'] });
      notifications.show({ message: 'Undone' });
      setUndoOpen(false);
    } catch (err) {
      setUndoOpen(false);
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Failed' });
    } finally {
      setBusy(false);
    }
  };
  const inPacks = action === 'buy' || action === 'open';

  const submit = async () => {
    const n = Number(count);
    if (!Number.isInteger(n) || n < 1) {
      notifications.show({ color: 'red', message: 'Enter a whole number of 1 or more.' });
      return;
    }
    const base = { occurredOn: day, ...(note.trim() ? { note: note.trim() } : {}) };
    const bodies: Record<Action, [string, Record<string, unknown>]> = {
      buy: ['movements', { ...base, to: { bucket: 'sealed' }, packs: n, reason: 'purchase' }],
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
    const [path, body]: [string, Record<string, unknown>] = sale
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
        { method: 'POST', body },
      );
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'track'] });
      if (sale) await queryClient.invalidateQueries({ queryKey: [collectionId, 'orders'] });
      const gain = sale ? result.lines?.[0]?.gainMinor : undefined;
      notifications.show({
        message: sale
          ? gain == null
            ? 'Sale recorded (gain unknown: no cost for this track).'
            : `Sale recorded: ${gain >= 0 ? 'gain' : 'loss'} of ${formatMoney(Math.abs(gain), currency)}.`
          : 'Recorded',
      });
      setNote('');
      setPrice(null);
      setFees(null);
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Failed' });
    } finally {
      setBusy(false);
    }
  };

  if (!view.data) return <Loader />;
  return (
    <Stack>
      <SimpleGrid cols={2} spacing="xs">
        {(Object.keys(BUCKET_LABELS) as Bucket[]).map((b) => {
          const pieces = view.data.balance.filter((x) => x.bucket === b).reduce((a, x) => a + x.pieces, 0);
          return (
            <Paper key={b} withBorder p="xs">
              <Text size="xs" c="dimmed">
                {BUCKET_LABELS[b]}
              </Text>
              <Text fw={600}>{piecesText(pieces, ppp, b === 'sealed' || b === 'used_pack')}</Text>
            </Paper>
          );
        })}
      </SimpleGrid>

      <Paper withBorder p="sm">
        <Stack gap="xs">
          <Text fw={500} size="sm">
            Record
          </Text>
          <SegmentedControl
            size="xs"
            fullWidth
            value={action}
            onChange={(v) => setAction(v as Action)}
            data={[
              { value: 'buy', label: 'Bought' },
              { value: 'open', label: 'Opened' },
              { value: 'install', label: 'Installed' },
              { value: 'remove', label: 'Took up' },
              { value: 'sell', label: 'Sold' },
            ]}
          />
          <Group grow align="flex-end">
            <NumberInput
              label={inPacks ? 'Packs' : 'Pieces'}
              min={1}
              value={count}
              onChange={setCount}
              allowDecimal={false}
            />
            <TextInput label="Date" type="date" value={day} onChange={(e) => setDay(e.currentTarget.value)} />
          </Group>
          {action === 'sell' && (
            <>
              <ReferenceSelect
                collectionId={collectionId}
                kind="retailer"
                label="Sold to / through"
                placeholder="Optional"
                value={buyer}
                onChange={setBuyer}
              />
              <Group grow align="flex-end">
                <MoneyInput
                  label="Price for these pieces"
                  placeholder="Optional"
                  currency={currency}
                  value={price === null ? null : { amountMinor: price, currency }}
                  onChange={(v) => setPrice(v?.amountMinor ?? null)}
                />
                <MoneyInput
                  label="Fees"
                  placeholder="Optional"
                  currency={currency}
                  value={fees === null ? null : { amountMinor: fees, currency }}
                  onChange={(v) => setFees(v?.amountMinor ?? null)}
                />
              </Group>
            </>
          )}
          <TextInput
            label="Note"
            placeholder="Yard ladder"
            value={note}
            onChange={(e) => setNote(e.currentTarget.value)}
            disabled={action === 'open'}
          />
          <Text size="xs" c="dimmed">
            {action === 'buy' && `Adds ${Number(count) * ppp || 0} pieces as sealed packs.`}
            {action === 'open' && 'Moves packs from sealed to loose (a mixed pack fills its contents’ lots).'}
            {action === 'install' && 'Moves loose pieces onto the layout.'}
            {action === 'remove' && 'Moves pieces from the layout back to loose.'}
            {action === 'sell' &&
              (price === null
                ? 'Removes loose pieces from your count. Add a price to record the sale and its gain.'
                : 'Records a sale and removes the pieces; the gain uses what this track cost you per piece.')}
          </Text>
          <Button onClick={submit} loading={busy}>
            Record
          </Button>
        </Stack>
      </Paper>

      <Group justify="space-between">
        <Text fw={500} size="sm">
          History
        </Text>
        {lastRecorded && (
          <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setUndoOpen(true)}>
            Undo last entry
          </Button>
        )}
      </Group>
      {undoOpen && lastRecorded && (
        // Inline, not a pop-up: this panel is already a drawer, and a modal on top of it misbehaves.
        <Paper withBorder p="sm" bg="var(--mantine-color-default-hover)">
          <Text size="sm">
            Undo the entry you recorded most recently: {describe(lastRecorded)}
            {lastRecorded.note ? ` (${lastRecorded.note})` : ''}? The counts go back to what they were before it.
          </Text>
          <Group justify="flex-end" gap="xs" mt="xs">
            <Button size="xs" variant="default" onClick={() => setUndoOpen(false)}>
              Cancel
            </Button>
            <Button size="xs" loading={busy} onClick={undo}>
              Undo
            </Button>
          </Group>
        </Paper>
      )}
      {view.data.movements.length === 0 && (
        <Text size="sm" c="dimmed">
          No movements yet.
        </Text>
      )}
      <Stack gap={4}>
        {[...view.data.movements].reverse().map((m) => (
          <Group key={m.id} justify="space-between" wrap="nowrap">
            <Text size="sm">
              {REASON_LABELS[m.reason] ?? m.reason} {m.pieces} pc{m.pieces === 1 ? '' : 's'}
              <Text span c="dimmed" size="xs">
                {' '}
                {m.fromBucket ? BUCKET_LABELS[m.fromBucket].toLowerCase() : 'in'} →{' '}
                {m.toBucket ? BUCKET_LABELS[m.toBucket].toLowerCase() : 'out'}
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
  );
}

/** Track kept as single items (a turnout with its own serial, a bridge): not counted in pieces. */
function SingleTrack({ collectionId }: { collectionId: string }) {
  const navigate = useNavigate();
  const items = useItemSummaries(collectionId, { statuses: ['owned', 'preordered', 'wishlist'], category: 'track' });
  const singles = (items.data ?? []).filter((i) => i.trackingMode === 'unit' && i.role === 'normal');
  if (singles.length === 0) return null;
  return (
    <>
      <Title order={4} mt="md">
        Tracked one by one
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
                  {i.displayName ?? 'Unnamed track'}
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
