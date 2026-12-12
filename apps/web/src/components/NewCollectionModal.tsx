// A new collection (decided 2026-11-28): one per scale, or a club collection next to your
// own. You become its owner. Its lists start as the starter lists or as a copy of one of
// your collections' lists (with your edits), chosen each time.

import { Button, Group, Modal, SegmentedControl, Select, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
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
  const { t } = useTranslation(['settings', 'common']);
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
      setError(t('newCollection.needName'));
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
      notifications.show({ message: t('newCollection.created', { name: name.trim() }) });
      onClose();
      setName('');
      navigate(`/c/${collection.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('newCollection.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title={t('newCollection.title')}>
      <Stack>
        <TextInput
          label={t('newCollection.name')}
          placeholder={t('newCollection.namePlaceholder')}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          data-autofocus
        />
        <SegmentedControl
          aria-label={t('newCollection.kindLabel')}
          value={kind}
          onChange={(v) => setKind(v as 'personal' | 'club')}
          data={[
            { value: 'personal', label: t('newCollection.personal') },
            { value: 'club', label: t('newCollection.club') },
          ]}
        />
        <Group grow align="flex-start">
          <Select
            label={t('newCollection.currency')}
            data={currencyOptions(currency)}
            value={currency}
            searchable
            allowDeselect={false}
            onChange={(v) => setCurrency(v ?? defaultCurrency)}
          />
          <Select
            label={t('newCollection.units')}
            data={[
              { value: 'imperial', label: t('units.imperial') },
              { value: 'metric', label: t('units.metric') },
            ]}
            value={units}
            allowDeselect={false}
            onChange={(v) => setUnits((v ?? 'imperial') as 'imperial' | 'metric')}
          />
        </Group>
        <Stack gap={6}>
          <Text size="sm" fw={500}>
            {t('newCollection.lists')}
          </Text>
          <SegmentedControl
            aria-label={t('newCollection.lists')}
            value={lists}
            onChange={(v) => setLists(v as 'starter' | 'copy')}
            data={[
              { value: 'starter', label: t('newCollection.starter') },
              { value: 'copy', label: t('newCollection.copy') },
            ]}
          />
          {lists === 'copy' ? (
            <Select
              aria-label={t('newCollection.copyFrom')}
              data={(collections.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
              value={copyFrom}
              allowDeselect={false}
              onChange={setCopyFrom}
            />
          ) : (
            <Text size="xs" c="dimmed">
              {t('newCollection.starterHint')}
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
            {t('common:cancel')}
          </Button>
          <Button loading={busy} onClick={create}>
            {t('newCollection.create')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
