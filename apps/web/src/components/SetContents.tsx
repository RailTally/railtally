// "What's in this set" on a set's (pack's) page (decided 2026-11-27): each item with a link,
// its cost share (editable), and the track that went, or will go, to the Track page.

import { Anchor, Badge, Button, Group, Loader, NumberInput, Paper, Stack, Table, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { CATEGORY_LABELS, STATUS_COLORS, STATUS_LABELS } from '../lib/labels.ts';
import type { Category, Status } from '../lib/queries.ts';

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
  track: { productId: string; name: string; pieces: number }[];
  trackAdded: boolean;
}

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
  const key = [collectionId, 'item', itemId, 'set'];
  const set = useQuery({
    queryKey: key,
    queryFn: () => api<SetView>(inCollection(collectionId, `/items/${itemId}/set`)),
  });
  const [editing, setEditing] = useState<Record<string, number> | null>(null);
  const [busy, setBusy] = useState(false);
  if (!set.data) return <Loader />;
  const { pieces, track, trackAdded } = set.data;
  const totalWeight = pieces.reduce((a, p) => a + (editing?.[p.itemId] ?? p.costWeight), 0);

  const saveWeights = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      await api(inCollection(collectionId, `/items/${itemId}/cost-weights`), {
        method: 'PUT',
        body: Object.entries(editing).map(([id, costWeight]) => ({ itemId: id, costWeight })),
      });
      setEditing(null);
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not save.' });
    } finally {
      setBusy(false);
    }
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
          {canEdit && pieces.length > 1 && !editing && (
            <Button
              size="xs"
              variant="default"
              onClick={() => setEditing(Object.fromEntries(pieces.map((p) => [p.itemId, p.costWeight])))}
            >
              Change cost shares
            </Button>
          )}
        </Group>
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Item</Table.Th>
              <Table.Th>Status</Table.Th>
              <Table.Th ta="right">Cost share</Table.Th>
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
            <Text size="sm">{track.map((t) => `${t.pieces} × ${t.name}`).join(', ')}</Text>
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
    </Paper>
  );
}
