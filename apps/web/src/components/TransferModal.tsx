// Move or give away items (decided 2026-11-28): to another collection on this RailTally, or
// as a file for another install. Asks each time whether the originals move (to this
// collection's trash) or are given away (they stay here as Given away); a file can also be
// just a copy. What comes along is four checkboxes, all on by default. Anything that would
// stop it (an item on an order here, a set item on its own…) shows before confirming.

import {
  Alert,
  Button,
  Checkbox,
  Group,
  Modal,
  Radio,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { useCollections } from '../lib/auth.ts';

type Destination = 'collection' | 'file';
type Mode = 'move' | 'give_away' | 'copy';

const INCLUDE_LABELS = {
  photos: 'Photos and files',
  details: 'Details and condition (weight, couplers, DCC, condition, notes, location, tags…)',
  history: 'Values and history (values, modifications, status history)',
  paid: 'What you paid',
} as const;
type IncludeKey = keyof typeof INCLUDE_LABELS;

export function TransferModal({
  opened,
  collectionId,
  items,
  onClose,
  onDone,
}: {
  opened: boolean;
  collectionId: string;
  items: { id: string; displayName: string | null }[];
  onClose: () => void;
  onDone?: () => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const collections = useCollections(true);
  const others = (collections.data ?? []).filter((c) => c.id !== collectionId && c.role !== 'viewer');
  const [destination, setDestination] = useState<Destination>('collection');
  const [targetId, setTargetId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('move');
  const [toName, setToName] = useState('');
  const [include, setInclude] = useState<Record<IncludeKey, boolean>>({
    photos: true,
    details: true,
    history: true,
    paid: true,
  });
  const [busy, setBusy] = useState(false);
  const itemIds = items.map((i) => i.id);
  const effectiveMode: Mode = destination === 'file' && mode === 'move' ? 'copy' : mode;

  const check = useQuery({
    queryKey: [collectionId, 'transfer-check', itemIds.join(','), effectiveMode],
    queryFn: () =>
      api<{ problems: string[] }>(inCollection(collectionId, '/items/transfer-check'), {
        method: 'POST',
        body: { itemIds, mode: effectiveMode },
      }),
    enabled: opened && itemIds.length > 0,
  });
  const problems = check.data?.problems ?? [];
  const what = items.length === 1 ? `"${items[0]?.displayName ?? 'this item'}"` : `${items.length} items`;

  const done = async (message: string) => {
    await queryClient.invalidateQueries({ queryKey: [collectionId] });
    notifications.show({ message });
    onDone?.();
    onClose();
  };

  const go = async () => {
    setBusy(true);
    try {
      if (destination === 'collection') {
        if (!targetId) return;
        const r = await api<{ itemIds: string[]; createdReferences: number }>(
          inCollection(collectionId, '/items/transfer'),
          { method: 'POST', body: { targetCollectionId: targetId, itemIds, mode, include } },
        );
        await queryClient.invalidateQueries({ queryKey: [targetId] });
        const target = others.find((c) => c.id === targetId)?.name ?? 'the other collection';
        await done(
          `${r.itemIds.length} item${r.itemIds.length === 1 ? '' : 's'} ${mode === 'move' ? 'moved' : 'given'} to ${target}${
            r.createdReferences ? `; ${r.createdReferences} list entries added there` : ''
          }.`,
        );
        if (mode === 'move') navigate(`/c/${collectionId}/items`);
        return;
      }
      // A file: the browser downloads the zip.
      const res = await fetch(inCollection(collectionId, '/items/transfer-export'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ itemIds, mode: effectiveMode, include, toName: toName.trim() || undefined }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(data.message ?? 'Could not make the file.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download =
        /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'railtally-items.zip';
      a.click();
      URL.revokeObjectURL(url);
      await done(
        effectiveMode === 'give_away'
          ? `File saved, and ${what} marked Given away. Import it on the other RailTally (Import page).`
          : 'File saved. Import it on the other RailTally (Import page).',
      );
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof ApiError || err instanceof Error ? err.message : 'Could not do that.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title={`Move or give away ${what}`} size="lg">
      <Stack>
        <SegmentedControl
          value={destination}
          onChange={(v) => {
            setDestination(v as Destination);
            if (v === 'file' && mode === 'move') setMode('give_away');
          }}
          data={[
            { value: 'collection', label: 'To another collection here' },
            { value: 'file', label: 'As a file for another RailTally' },
          ]}
        />
        {destination === 'collection' &&
          (others.length ? (
            <Select
              label="Collection"
              placeholder="Pick a collection"
              data={others.map((c) => ({ value: c.id, label: c.name }))}
              value={targetId}
              onChange={setTargetId}
            />
          ) : (
            <Text size="sm" c="dimmed">
              You aren't an editor of any other collection here. Use a file instead, or ask the other collection's owner
              to invite you.
            </Text>
          ))}
        <Radio.Group label="And the originals here?" value={mode} onChange={(v) => setMode(v as Mode)}>
          <Stack gap={6} mt={4}>
            {destination === 'collection' && (
              <Radio value="move" label="Move them: they leave this collection (to its trash, so it can be undone)" />
            )}
            <Radio
              value="give_away"
              label="Give them away: they stay here as Given away, keeping what you paid and their history"
            />
            {destination === 'file' && <Radio value="copy" label="Keep them here as they are (the file is a copy)" />}
          </Stack>
        </Radio.Group>
        {destination === 'file' && mode === 'give_away' && (
          <TextInput
            label="Given to"
            placeholder="The club"
            value={toName}
            onChange={(e) => setToName(e.currentTarget.value)}
          />
        )}
        <Stack gap={6}>
          <Text size="sm" fw={500}>
            What comes along
          </Text>
          {(Object.keys(INCLUDE_LABELS) as IncludeKey[]).map((k) => (
            <Checkbox
              key={k}
              label={INCLUDE_LABELS[k]}
              checked={include[k]}
              onChange={(e) => {
                const checked = e.currentTarget.checked;
                setInclude((s) => ({ ...s, [k]: checked }));
              }}
            />
          ))}
          <Text size="xs" c="dimmed">
            Orders and receipts stay here. Makers, road names, locations and other list entries are matched by name in
            the other collection, and added there if missing.
          </Text>
        </Stack>
        {problems.length > 0 && (
          <Alert color="red" variant="light" title="Can't do this yet">
            {problems.map((p) => (
              <Text size="sm" key={p}>
                {p}
              </Text>
            ))}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={busy}
            disabled={problems.length > 0 || check.isPending || (destination === 'collection' && !targetId)}
            onClick={go}
          >
            {destination === 'file' ? 'Save the file' : mode === 'move' ? 'Move' : 'Give away'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
