// "What's in this set" on a set's (pack's) page (decided 2026-11-27): each item with a link,
// its cost share (editable), and the track that went, or will go, to the Track page. The
// contents can be changed afterwards: add items or track, or take one out (an item goes to
// the trash). By default the change is also remembered for the next copy of this set.

import {
  ActionIcon,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  Loader,
  Modal,
  NumberInput,
  Paper,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { CATEGORY_LABELS, STATUS_COLORS, STATUS_LABELS } from '../lib/labels.ts';
import type { Category, Status } from '../lib/queries.ts';
import { newSetRow, rowsToContents, type SetRow, SetRowsEditor } from './SetRows.tsx';

interface SetView {
  pieces: {
    itemId: string;
    name: string;
    category: Category;
    status: Status;
    roadNameId: string | null;
    roadNumber: string | null;
    costWeight: number;
  }[];
  track: { lineId: string; productId: string; name: string; pieces: number; addedOn: string | null }[];
  trackAdded: boolean;
}

type Removing = { itemId: string; name: string } | { trackLineId: string; name: string; added: boolean };

export function SetContents({
  collectionId,
  itemId,
  packStatus,
  canEdit,
  roadName,
}: {
  collectionId: string;
  itemId: string;
  packStatus: Status;
  canEdit: boolean;
  roadName: (id: string | null) => string | null | undefined;
}) {
  const queryClient = useQueryClient();
  const set = useQuery({
    queryKey: [collectionId, 'item', itemId, 'set'],
    queryFn: () => api<SetView>(inCollection(collectionId, `/items/${itemId}/set`)),
  });
  const [editing, setEditing] = useState<Record<string, number> | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Removing | null>(null);
  const [busy, setBusy] = useState(false);
  if (!set.data) return <Loader />;
  const { pieces, track, trackAdded } = set.data;
  const totalWeight = pieces.reduce((a, p) => a + (editing?.[p.itemId] ?? p.costWeight), 0);

  const call = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      return true;
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not save.' });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveWeights = async () => {
    if (!editing) return;
    const ok = await call(() =>
      api(inCollection(collectionId, `/items/${itemId}/cost-weights`), {
        method: 'PUT',
        body: Object.entries(editing).map(([id, costWeight]) => ({ itemId: id, costWeight })),
      }),
    );
    if (ok) setEditing(null);
  };

  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start">
          <div>
            <Title order={4}>What's in this set</Title>
            <Text size="sm" c="dimmed">
              Each item is counted and valued on its own; the set's price is split by cost share.
            </Text>
          </div>
          {canEdit && !editing && (
            <Group gap="xs">
              {pieces.length > 1 && (
                <Button
                  size="xs"
                  variant="default"
                  onClick={() => setEditing(Object.fromEntries(pieces.map((p) => [p.itemId, p.costWeight])))}
                >
                  Change cost shares
                </Button>
              )}
              <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setAdding(true)}>
                Add to this set
              </Button>
            </Group>
          )}
        </Group>
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Item</Table.Th>
              <Table.Th>Status</Table.Th>
              <Table.Th ta="right">Cost share</Table.Th>
              {canEdit && <Table.Th w={40} />}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {pieces.map((p) => {
              const weight = editing?.[p.itemId] ?? p.costWeight;
              return (
                <Table.Tr key={p.itemId}>
                  <Table.Td>
                    <Anchor component={Link} to={`/c/${collectionId}/items/${p.itemId}`} size="sm">
                      {p.name}
                    </Anchor>
                    <Text size="xs" c="dimmed">
                      {[CATEGORY_LABELS[p.category], roadName(p.roadNameId), p.roadNumber].filter(Boolean).join(' · ')}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    {p.status !== packStatus && (
                      <Badge size="sm" variant="light" color={STATUS_COLORS[p.status]}>
                        {STATUS_LABELS[p.status]}
                      </Badge>
                    )}
                  </Table.Td>
                  <Table.Td ta="right">
                    {editing ? (
                      <NumberInput
                        aria-label={`Cost share for ${p.name}`}
                        size="xs"
                        w={80}
                        ml="auto"
                        min={0}
                        value={weight}
                        onChange={(v) => setEditing({ ...editing, [p.itemId]: Math.max(0, Number(v) || 0) })}
                      />
                    ) : (
                      <Text size="sm">
                        {weight}
                        <Text span size="xs" c="dimmed">
                          {totalWeight ? ` (${Math.round((weight / totalWeight) * 100)}%)` : ''}
                        </Text>
                      </Text>
                    )}
                  </Table.Td>
                  {canEdit && (
                    <Table.Td>
                      {pieces.length > 1 && !editing && (
                        <ActionIcon
                          variant="subtle"
                          color="red"
                          aria-label={`Take ${p.name} out of the set`}
                          onClick={() => setRemoving({ itemId: p.itemId, name: p.name })}
                        >
                          <IconTrash size={16} />
                        </ActionIcon>
                      )}
                    </Table.Td>
                  )}
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
        {editing && (
          <Group justify="flex-end">
            <Button size="xs" variant="default" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button size="xs" loading={busy} onClick={saveWeights}>
              Save shares
            </Button>
          </Group>
        )}
        {track.length > 0 && (
          <div>
            <Text size="sm" fw={500}>
              Track
            </Text>
            {track.map((t) => (
              <Group key={t.lineId} gap={4}>
                <Text size="sm">
                  {t.pieces} × {t.name}
                </Text>
                {canEdit && (
                  <ActionIcon
                    size="sm"
                    variant="subtle"
                    color="red"
                    aria-label={`Take ${t.name} out of the set`}
                    onClick={() => setRemoving({ trackLineId: t.lineId, name: t.name, added: t.addedOn !== null })}
                  >
                    <IconTrash size={14} />
                  </ActionIcon>
                )}
              </Group>
            ))}
            <Text size="xs" c="dimmed">
              {trackAdded ? 'Added to your ' : 'Goes to your '}
              <Anchor component={Link} to={`/c/${collectionId}/track`} size="xs">
                Track page
              </Anchor>
              {trackAdded ? '.' : ' when the set is marked owned.'}
            </Text>
          </div>
        )}
      </Stack>

      <AddToSet
        opened={adding}
        collectionId={collectionId}
        trackAdded={packStatus === 'owned'}
        busy={busy}
        onClose={() => setAdding(false)}
        onAdd={async (body) => {
          const ok = await call(() =>
            api(inCollection(collectionId, `/items/${itemId}/set/add`), { method: 'POST', body }),
          );
          if (ok) setAdding(false);
        }}
      />
      <RemoveFromSet
        removing={removing}
        busy={busy}
        onClose={() => setRemoving(null)}
        onRemove={async (updateSaved) => {
          if (!removing) return;
          const target = 'itemId' in removing ? { itemId: removing.itemId } : { trackLineId: removing.trackLineId };
          const ok = await call(() =>
            api(inCollection(collectionId, `/items/${itemId}/set/remove`), {
              method: 'POST',
              body: { ...target, updateSaved },
            }),
          );
          if (ok) setRemoving(null);
        }}
      />
    </Paper>
  );
}

function AddToSet({
  opened,
  collectionId,
  trackAdded,
  busy,
  onClose,
  onAdd,
}: {
  opened: boolean;
  collectionId: string;
  trackAdded: boolean;
  busy: boolean;
  onClose: () => void;
  onAdd: (body: { contents: ReturnType<typeof rowsToContents>; updateSaved: boolean }) => void;
}) {
  const [rows, setRows] = useState<SetRow[]>(() => [newSetRow('rolling_stock')]);
  const [remember, setRemember] = useState(true);
  const filled = rows.filter((r) => r.name.trim());
  return (
    <Modal opened={opened} onClose={onClose} title="Add to this set" size="xl">
      <Stack>
        <Text size="sm" c="dimmed">
          New items get the set's status and date.{' '}
          {trackAdded
            ? 'Track is added to your Track page now.'
            : 'Track goes to your Track page when the set is owned.'}
        </Text>
        <SetRowsEditor collectionId={collectionId} rows={rows} setRows={setRows} />
        <Checkbox
          label="Also remember this for the next copy of this set"
          checked={remember}
          onChange={(e) => setRemember(e.currentTarget.checked)}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={busy}
            disabled={filled.length === 0}
            onClick={() => {
              onAdd({ contents: rowsToContents(filled), updateSaved: remember });
              setRows([newSetRow('rolling_stock')]);
            }}
          >
            Add
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function RemoveFromSet({
  removing,
  busy,
  onClose,
  onRemove,
}: {
  removing: Removing | null;
  busy: boolean;
  onClose: () => void;
  onRemove: (updateSaved: boolean) => void;
}) {
  const [remember, setRemember] = useState(true);
  const isTrack = removing !== null && 'trackLineId' in removing;
  const trackCounted = removing !== null && 'trackLineId' in removing && removing.added;
  return (
    <Modal opened={!!removing} onClose={onClose} title={`Take "${removing?.name ?? ''}" out of the set?`}>
      <Stack>
        <Text size="sm">
          {isTrack
            ? trackCounted
              ? 'Its loose pieces come back off your Track page. Pieces already on the layout or flagged stay; fix those on the Track page if needed.'
              : 'This copy of the set will no longer list this track.'
            : 'The item goes to the trash (you can restore it from Settings → Trash) and the set’s price is split across the rest. To keep an item you sold separately, use Sell on its page instead.'}
        </Text>
        {
          <Checkbox
            label="Also remove it from the saved contents for the next copy of this set"
            checked={remember}
            onChange={(e) => setRemember(e.currentTarget.checked)}
          />
        }
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button color="red" loading={busy} onClick={() => onRemove(remember)}>
            Take it out
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
