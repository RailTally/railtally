// A new collection (decided 2026-11-28): one per scale, or a club collection next to your
// own. You become its owner. Its lists start as the starter lists or as a copy of one of
// your collections' lists (with your edits), chosen each time.

import { Button, Group, Modal, SegmentedControl, Select, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, api } from '../lib/api.ts';
import { useCollections } from '../lib/auth.ts';
import { currencyOptions } from '../lib/money.ts';

export function NewCollectionModal({
  opened,
  onClose,
  currentId,
  defaultCurrency,
  defaultUnits,
}: {
  opened: boolean;
  onClose: () => void;
  /** The collection open now: the default to copy lists from. */
  currentId: string;
  defaultCurrency: string;
  defaultUnits: 'imperial' | 'metric';
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const collections = useCollections(true);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'personal' | 'club'>('personal');
  const [currency, setCurrency] = useState(defaultCurrency);
  const [units, setUnits] = useState<'imperial' | 'metric'>(defaultUnits);
  const [lists, setLists] = useState<'starter' | 'copy'>('starter');
  const [copyFrom, setCopyFrom] = useState<string | null>(currentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    if (!name.trim()) {
      setError('Give it a name');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { collection } = await api<{ collection: { id: string } }>('/api/collections', {
        method: 'POST',
        body: {
          name: name.trim(),
          kind,
          baseCurrency: currency,
          units,
          copyListsFrom: lists === 'copy' ? copyFrom : null,
        },
      });
      await queryClient.invalidateQueries({ queryKey: ['collections'] });
      notifications.show({ message: `Created "${name.trim()}". You're its owner.` });
      onClose();
      setName('');
      navigate(`/c/${collection.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create it.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title="New collection">
      <Stack>
        <TextInput
          label="Name"
          placeholder="My HO scale, Riverside Model Railroad Club…"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          data-autofocus
        />
        <SegmentedControl
          value={kind}
          onChange={(v) => setKind(v as 'personal' | 'club')}
          data={[
            { value: 'personal', label: 'Personal' },
            { value: 'club', label: 'Club' },
          ]}
        />
        <Group grow align="flex-start">
          <Select
            label="Currency"
            data={currencyOptions(currency)}
            value={currency}
            searchable
            allowDeselect={false}
            onChange={(v) => setCurrency(v ?? defaultCurrency)}
          />
          <Select
            label="Units"
            data={[
              { value: 'imperial', label: 'Imperial (oz, in, ft)' },
              { value: 'metric', label: 'Metric (g, mm, m)' },
            ]}
            value={units}
            allowDeselect={false}
            onChange={(v) => setUnits((v ?? 'imperial') as 'imperial' | 'metric')}
          />
        </Group>
        <Stack gap={6}>
          <Text size="sm" fw={500}>
            Lists (makers, road names, scales, car types, locations…)
          </Text>
          <SegmentedControl
            value={lists}
            onChange={(v) => setLists(v as 'starter' | 'copy')}
            data={[
              { value: 'starter', label: 'Starter lists' },
              { value: 'copy', label: 'Copy from a collection' },
            ]}
          />
          {lists === 'copy' ? (
            <Select
              aria-label="Copy lists from"
              data={(collections.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
              value={copyFrom}
              allowDeselect={false}
              onChange={setCopyFrom}
            />
          ) : (
            <Text size="xs" c="dimmed">
              The built-in lists, the same your first collection started with. Set its scales and regions in Settings
              afterwards.
            </Text>
          )}
        </Stack>
        {error && (
          <Text c="red" size="sm">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={create}>
            Create collection
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
