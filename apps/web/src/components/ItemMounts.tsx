// Loads riding on cars (§13 2026-12-11), on the item page. A car or locomotive lists what rides
// on it (a lumber load, a container, a loose decoder) with Add a load and Take off; a load says
// which car it rides on, with Change and Take off. The card shows only once something is
// linked; until then the page's More menu offers Add a load or Put it on a car. The rules (one
// level only, items still in the collection, no sets) are core's; the lists offered here come
// from the server, so nothing offered is refused.

import { Anchor, Badge, Button, Group, Modal, Select, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiError, api, inCollection } from '../lib/api.ts';
import type { ItemView } from '../lib/items.ts';
import { STATUS_COLORS, STATUS_LABELS } from '../lib/labels.ts';
import type { Category, ItemSummary, Status } from '../lib/queries.ts';
import { roadLabel } from '../pages/ItemsPage.tsx';
import { Card } from './Facts.tsx';

export interface MountSummary extends ItemSummary {
  version: number;
  inTrash: boolean;
}

interface Mounts {
  ridesOn: MountSummary | null;
  carrying: MountSummary[];
  /** Server's answer: rolling stock qualifies only as a container or trailer. */
  canBeLoad: boolean;
}

const HOSTS: readonly Category[] = ['rolling_stock', 'locomotive'];
const GONE: readonly Status[] = ['sold', 'traded', 'given_away', 'lost', 'disposed'];

export function useItemMounts(collectionId: string, itemId: string) {
  return useQuery({
    queryKey: [collectionId, 'item', itemId, 'mounts'],
    queryFn: () => api<Mounts>(inCollection(collectionId, `/items/${itemId}/mounts`)),
  });
}

/** What the item page's More menu offers for this item: Add a load, Put it on a car. */
export function mountActions(item: ItemView, mounts: Mounts | undefined): { addLoad: boolean; putOnCar: boolean } {
  const editable = !!mounts && !item.deletedAt && item.role !== 'pack' && !GONE.includes(item.status);
  return {
    addLoad: editable && HOSTS.includes(item.category) && !mounts?.ridesOn,
    putOnCar: editable && !!mounts?.canBeLoad && !mounts?.ridesOn && mounts?.carrying.length === 0,
  };
}

export function ItemMounts({
  collectionId,
  item,
  canEdit,
  picking,
  onPicking,
}: {
  collectionId: string;
  item: ItemView;
  canEdit: boolean;
  /** The picker the page asked for (from its More menu), if any. */
  picking: 'cars' | 'loads' | null;
  onPicking: (side: 'cars' | 'loads' | null) => void;
}) {
  const { t } = useTranslation('items');
  const queryClient = useQueryClient();
  const mounts = useItemMounts(collectionId, item.id);
  const setPicking = onPicking;
  const [busy, setBusy] = useState(false);
  if (!mounts.data) return null;
  const { ridesOn, carrying } = mounts.data;

  const editable = canEdit && !item.deletedAt && item.role !== 'pack' && !GONE.includes(item.status);
  const isHost = HOSTS.includes(item.category) && item.role !== 'pack' && !ridesOn;
  const linked = ridesOn !== null || carrying.length > 0;

  const label = (m: MountSummary) => {
    const name = m.displayName ?? t('mounts.unnamed');
    const road = roadLabel(m);
    return road && !name.includes(road) ? `${name} · ${road}` : name;
  };

  /** Puts `itemId` (at `version`) on `on`, or takes it off with null. */
  const ride = async (itemId: string, version: number, on: string | null) => {
    setBusy(true);
    try {
      await api(inCollection(collectionId, `/items/${itemId}`), {
        method: 'PATCH',
        body: { version, mountedOnItemId: on },
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      return true;
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : t('mounts.failed') });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const badges = (m: MountSummary) => (
    <>
      {m.status !== 'owned' && (
        <Badge size="sm" variant="light" color={STATUS_COLORS[m.status]}>
          {STATUS_LABELS[m.status]}
        </Badge>
      )}
      {m.inTrash && (
        <Badge size="sm" color="red">
          {t('detail.inTrash')}
        </Badge>
      )}
    </>
  );

  const picker = picking && (
    <PickModal
      collectionId={collectionId}
      itemId={item.id}
      side={picking}
      label={label}
      busy={busy}
      onClose={() => setPicking(null)}
      onPick={async (m) => {
        const ok = picking === 'loads' ? await ride(m.id, m.version, item.id) : await ride(item.id, item.version, m.id);
        if (ok) setPicking(null);
      }}
    />
  );
  if (!linked) return picker || null;

  return (
    <Card title={carrying.length > 0 ? t('mounts.loadsTitle') : t('mounts.carTitle')}>
      {ridesOn && (
        <Group justify="space-between" wrap="nowrap">
          <Group gap="xs">
            <Text size="sm">{t('mounts.ridesOn')}</Text>
            <Anchor component={Link} to={`/c/${collectionId}/items/${ridesOn.id}`} size="sm">
              {label(ridesOn)}
            </Anchor>
            {badges(ridesOn)}
          </Group>
          {editable && (
            <Group gap="xs" wrap="nowrap">
              {mounts.data.canBeLoad && (
                <Button size="xs" variant="default" onClick={() => setPicking('cars')}>
                  {t('mounts.change')}
                </Button>
              )}
              <Button size="xs" variant="default" loading={busy} onClick={() => ride(item.id, item.version, null)}>
                {t('mounts.takeOff')}
              </Button>
            </Group>
          )}
        </Group>
      )}
      {carrying.map((m) => (
        <Group key={m.id} justify="space-between" wrap="nowrap">
          <Group gap="xs">
            <Anchor component={Link} to={`/c/${collectionId}/items/${m.id}`} size="sm">
              {label(m)}
            </Anchor>
            {badges(m)}
          </Group>
          {editable && (
            <Button size="xs" variant="default" loading={busy} onClick={() => ride(m.id, m.version, null)}>
              {t('mounts.takeOff')}
            </Button>
          )}
        </Group>
      ))}
      {editable && isHost && (
        <Group gap="xs" mt={4}>
          <Button size="xs" variant="light" onClick={() => setPicking('loads')}>
            {t('mounts.addLoad')}
          </Button>
        </Group>
      )}
      {picker}
    </Card>
  );
}

function PickModal({
  collectionId,
  itemId,
  side,
  label,
  busy,
  onClose,
  onPick,
}: {
  collectionId: string;
  itemId: string;
  side: 'cars' | 'loads';
  label: (m: MountSummary) => string;
  busy: boolean;
  onClose: () => void;
  onPick: (m: MountSummary) => void;
}) {
  const { t } = useTranslation(['items', 'common']);
  const [chosen, setChosen] = useState<string | null>(null);
  const candidates = useQuery({
    queryKey: [collectionId, 'item', itemId, 'mount-candidates', side],
    queryFn: async () =>
      (
        await api<{ items: MountSummary[] }>(
          inCollection(collectionId, `/items/${itemId}/mount-candidates?side=${side}`),
        )
      ).items,
  });
  const list = candidates.data ?? [];
  const picked = list.find((m) => m.id === chosen);
  return (
    <Modal opened onClose={onClose} title={side === 'loads' ? t('mounts.addLoad') : t('mounts.putOnCar')}>
      <Stack>
        <Text size="sm" c="dimmed">
          {side === 'loads' ? t('mounts.pickLoadHint') : t('mounts.pickCarHint')}
        </Text>
        <Select
          label={side === 'loads' ? t('mounts.load') : t('mounts.car')}
          placeholder={candidates.isPending ? t('mounts.loading') : t('mounts.search')}
          searchable
          limit={50}
          nothingFoundMessage={side === 'loads' ? t('mounts.noLoadCandidates') : t('mounts.noCarCandidates')}
          data={list.map((m) => ({ value: m.id, label: label(m) }))}
          value={chosen}
          onChange={setChosen}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('common:cancel')}
          </Button>
          <Button loading={busy} disabled={!picked} onClick={() => picked && onPick(picked)}>
            {side === 'loads' ? t('mounts.addButton') : t('mounts.putButton')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
