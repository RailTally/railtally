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
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { CATEGORY_LABELS, STATUS_COLORS, STATUS_LABELS } from '../lib/labels.ts';
import type { Category, Status } from '../lib/queries.ts';
import { Loading } from './Loading.tsx';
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
  const { t } = useTranslation('items');
  const queryClient = useQueryClient();
  const set = useQuery({
    queryKey: [collectionId, 'item', itemId, 'set'],
    queryFn: () => api<SetView>(inCollection(collectionId, `/items/${itemId}/set`)),
  });
  const [editing, setEditing] = useState<Record<string, number> | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Removing | null>(null);
  const [busy, setBusy] = useState(false);
  if (!set.data) return <Loading />;
  const { pieces, track, trackAdded } = set.data;
  const totalWeight = pieces.reduce((a, p) => a + (editing?.[p.itemId] ?? p.costWeight), 0);

  const call = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      return true;
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('set.saveFailed') });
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
            <Title order={4}>{t('set.title')}</Title>
            <Text size="sm" c="dimmed">
              {t('set.hint')}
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
                  {t('set.changeShares')}
                </Button>
              )}
              <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setAdding(true)}>
                {t('set.add')}
              </Button>
            </Group>
          )}
        </Group>
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('set.item')}</Table.Th>
              <Table.Th>{t('set.status')}</Table.Th>
              <Table.Th ta="right">{t('set.costShare')}</Table.Th>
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
                        aria-label={t('set.costShareFor', { name: p.name })}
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
                          {totalWeight ? t('set.percent', { percent: Math.round((weight / totalWeight) * 100) }) : ''}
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
                          aria-label={t('set.takeOut', { name: p.name })}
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
              {t('set.cancel')}
            </Button>
            <Button size="xs" loading={busy} onClick={saveWeights}>
              {t('set.saveShares')}
            </Button>
          </Group>
        )}
        {track.length > 0 && (
          <div>
            <Text size="sm" fw={500}>
              {t('set.track')}
            </Text>
            {track.map((line) => (
              <Group key={line.lineId} gap={4}>
                <Text size="sm">{t('set.trackLine', { count: line.pieces, name: line.name })}</Text>
                {canEdit && (
                  <ActionIcon
                    size="sm"
                    variant="subtle"
                    color="red"
                    aria-label={t('set.takeOut', { name: line.name })}
                    onClick={() =>
                      setRemoving({ trackLineId: line.lineId, name: line.name, added: line.addedOn !== null })
                    }
                  >
                    <IconTrash size={14} />
                  </ActionIcon>
                )}
              </Group>
            ))}
            <Text size="xs" c="dimmed">
              <Trans
                t={t}
                i18nKey={trackAdded ? 'set.trackAdded' : 'set.trackLater'}
                components={{ link: <Anchor component={Link} to={`/c/${collectionId}/track`} size="xs" /> }}
              />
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
  const { t } = useTranslation('items');
  const [rows, setRows] = useState<SetRow[]>(() => [newSetRow('rolling_stock')]);
  const [remember, setRemember] = useState(true);
  const filled = rows.filter((r) => r.name.trim());
  return (
    <Modal opened={opened} onClose={onClose} title={t('set.addTitle')} size="xl">
      <Stack>
        <Text size="sm" c="dimmed">
          {t('set.addHint')} {trackAdded ? t('set.addTrackNow') : t('set.addTrackLater')}
        </Text>
        <SetRowsEditor collectionId={collectionId} rows={rows} setRows={setRows} />
        <Checkbox
          label={t('set.rememberAdd')}
          checked={remember}
          onChange={(e) => setRemember(e.currentTarget.checked)}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('set.cancel')}
          </Button>
          <Button
            loading={busy}
            disabled={filled.length === 0}
            onClick={() => {
              onAdd({ contents: rowsToContents(filled), updateSaved: remember });
              setRows([newSetRow('rolling_stock')]);
            }}
          >
            {t('set.addButton')}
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
  const { t } = useTranslation('items');
  const [remember, setRemember] = useState(true);
  const isTrack = removing !== null && 'trackLineId' in removing;
  const trackCounted = removing !== null && 'trackLineId' in removing && removing.added;
  return (
    <Modal opened={!!removing} onClose={onClose} title={t('set.removeTitle', { name: removing?.name ?? '' })}>
      <Stack>
        <Text size="sm">
          {isTrack ? (trackCounted ? t('set.removeTrackCounted') : t('set.removeTrack')) : t('set.removeItem')}
        </Text>
        {
          <Checkbox
            label={t('set.rememberRemove')}
            checked={remember}
            onChange={(e) => setRemember(e.currentTarget.checked)}
          />
        }
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('set.cancel')}
          </Button>
          <Button color="red" loading={busy} onClick={() => onRemove(remember)}>
            {t('set.takeOutButton')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
