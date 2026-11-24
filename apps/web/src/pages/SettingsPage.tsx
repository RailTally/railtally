// Settings (roadmap 1.23): the collection itself (owner only), how things are shown, which
// scales you model, and the trash. Display settings save as soon as they change.

import {
  Button,
  Group,
  Loader,
  MultiSelect,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useParams } from 'react-router';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { useCollections } from '../lib/auth.ts';
import { type CollectionSettings, useReferenceList, useSettings } from '../lib/queries.ts';

const CURRENCIES = (() => {
  try {
    return Intl.supportedValuesOf('currency');
  } catch {
    return ['USD', 'CAD', 'EUR', 'GBP', 'AUD', 'JPY'];
  }
})();

// Browsers' lists often leave out "UTC" (the default for a new collection), so add it.
const TIMEZONES = (() => {
  try {
    return [...new Set(['UTC', ...Intl.supportedValuesOf('timeZone')])];
  } catch {
    return ['UTC'];
  }
})();

export function SettingsPage() {
  const { collectionId = '' } = useParams();
  const settings = useSettings(collectionId);
  const collections = useCollections(true);
  const role = collections.data?.find((c) => c.id === collectionId)?.role;
  if (!settings.data) return <Loader />;
  return (
    <Stack gap="md" maw={760} pb="xl">
      <Title order={2}>Settings</Title>
      <CollectionSection collectionId={collectionId} data={settings.data} canEdit={role === 'owner'} />
      <PreferencesSection collectionId={collectionId} data={settings.data} canEdit={role !== 'viewer'} />
      <TrashSection collectionId={collectionId} canEdit={role !== 'viewer'} />
    </Stack>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <div>
          <Title order={4}>{title}</Title>
          {description && (
            <Text size="sm" c="dimmed">
              {description}
            </Text>
          )}
        </div>
        {children}
      </Stack>
    </Paper>
  );
}

function CollectionSection({
  collectionId,
  data,
  canEdit,
}: {
  collectionId: string;
  data: CollectionSettings;
  canEdit: boolean;
}) {
  const queryClient = useQueryClient();
  const c = data.collection;
  const [name, setName] = useState(c.name);
  const [currency, setCurrency] = useState<string | null>(c.baseCurrency);
  const [units, setUnits] = useState<string>(c.units);
  const [timezone, setTimezone] = useState<string | null>(c.timezone);
  const [busy, setBusy] = useState(false);
  const changed = name !== c.name || currency !== c.baseCurrency || units !== c.units || timezone !== c.timezone;

  const save = async () => {
    const body: Record<string, unknown> = { version: c.version };
    if (name !== c.name) body.name = name;
    if (currency !== c.baseCurrency) body.baseCurrency = currency;
    if (units !== c.units) body.units = units;
    if (timezone !== c.timezone) body.timezone = timezone;
    setBusy(true);
    try {
      await api(inCollection(collectionId, ''), { method: 'PATCH', body });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'settings'] });
      await queryClient.invalidateQueries({ queryKey: ['collections'] });
      notifications.show({ message: 'Saved' });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Failed' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      title="Collection"
      description={canEdit ? 'Saved with the button at the bottom of this box.' : 'Only the owner can change these.'}
    >
      <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} disabled={!canEdit} />
      <Group grow align="flex-start">
        <Select
          label="Base currency"
          description="Costs and totals are shown in this currency. Locked once you have orders."
          data={CURRENCIES}
          value={currency}
          onChange={setCurrency}
          searchable
          allowDeselect={false}
          disabled={!canEdit}
        />
        <Select
          label="Timezone"
          data={TIMEZONES}
          value={timezone}
          onChange={setTimezone}
          searchable
          allowDeselect={false}
          disabled={!canEdit}
        />
      </Group>
      <div>
        <Text size="sm" fw={500} mb={4}>
          Units
        </Text>
        <SegmentedControl
          value={units}
          onChange={setUnits}
          disabled={!canEdit}
          data={[
            { value: 'imperial', label: 'Imperial (in, ft)' },
            { value: 'metric', label: 'Metric (mm, m)' },
          ]}
        />
      </div>
      {canEdit && (
        <Group justify="flex-end">
          <Button onClick={save} loading={busy} disabled={!changed}>
            Save collection details
          </Button>
        </Group>
      )}
    </Section>
  );
}

function PreferencesSection({
  collectionId,
  data,
  canEdit,
}: {
  collectionId: string;
  data: CollectionSettings;
  canEdit: boolean;
}) {
  const queryClient = useQueryClient();
  const scales = useReferenceList(collectionId, 'scale');
  const s = data.settings;
  const scaleOptions = (scales.data ?? []).map((x) => ({ value: x.id, label: x.name }));

  const update = async (patch: Partial<CollectionSettings['settings']>) => {
    try {
      await api(inCollection(collectionId, '/settings'), { method: 'PATCH', body: patch });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      notifications.show({ message: 'Saved' });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Failed' });
    }
  };

  return (
    <Section title="Preferences" description="Changes here save as soon as you make them.">
      <MultiSelect
        label="My scales"
        description="Manufacturers and product lines that only make other scales are hidden from dropdowns. Leave empty to see everything."
        data={scaleOptions}
        value={s['scales.mine']}
        onChange={(v) => update({ 'scales.mine': v })}
        searchable
        disabled={!canEdit}
      />
      <Select
        label="Default scale for new items"
        description={
          s['scales.mine'].length === 1
            ? 'Set automatically: it is your only scale.'
            : s['scales.mine'].length > 1
              ? 'Pick one of My scales.'
              : undefined
        }
        data={s['scales.mine'].length ? scaleOptions.filter((o) => s['scales.mine'].includes(o.value)) : scaleOptions}
        value={s['items.default_scale_id']}
        onChange={(v) => update({ 'items.default_scale_id': v })}
        searchable
        clearable
        disabled={!canEdit || s['scales.mine'].length === 1}
      />
      <div>
        <Text size="sm" fw={500} mb={4}>
          Condition scale
        </Text>
        <SegmentedControl
          value={s['display.condition_scale']}
          onChange={(v) => update({ 'display.condition_scale': v as 'plain' | 'collector' })}
          disabled={!canEdit}
          data={[
            { value: 'plain', label: 'Plain words (Excellent, Good…)' },
            { value: 'collector', label: 'Collector grades (C1–C10)' },
          ]}
        />
        <Text size="xs" c="dimmed" mt={4}>
          Only changes how condition is shown and picked; what's stored stays the same.
        </Text>
      </div>
      <Select
        label="Insurance export value"
        description="Which value an insurance export reports by default."
        data={[
          { value: 'replacement', label: 'Replacement cost' },
          { value: 'actual_cash', label: 'Actual cash value' },
          { value: 'both', label: 'Both' },
        ]}
        value={s['insurance.default_value_kind']}
        onChange={(v) => v && update({ 'insurance.default_value_kind': v as 'replacement' | 'actual_cash' | 'both' })}
        allowDeselect={false}
        disabled={!canEdit}
      />
      <Switch
        label="Track spending that isn't for items"
        description="Adds expense lines (paint, tools, club dues) to orders and spend totals."
        checked={s['spend_tracking.enabled']}
        onChange={(e) => update({ 'spend_tracking.enabled': e.currentTarget.checked })}
        disabled={!canEdit}
      />
    </Section>
  );
}

interface TrashEntry {
  type: string;
  id: string;
  name: string | null;
  deletedAt: number;
  childCount?: number;
}

const TYPE_LABELS: Record<string, string> = {
  item: 'Item',
  product: 'Catalog entry',
  order: 'Order',
  road_name: 'Road name',
  manufacturer: 'Manufacturer',
  location: 'Location',
};

function TrashSection({ collectionId, canEdit }: { collectionId: string; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const trash = useQuery({
    queryKey: [collectionId, 'trash'],
    queryFn: async () => (await api<{ items: TrashEntry[] }>(inCollection(collectionId, '/trash'))).items,
  });
  const restore = async (t: TrashEntry) => {
    try {
      await api(inCollection(collectionId, '/trash/restore'), { method: 'POST', body: { type: t.type, id: t.id } });
      await queryClient.invalidateQueries({ queryKey: [collectionId] });
      notifications.show({ message: `Restored "${t.name ?? 'item'}"` });
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Failed' });
    }
  };
  return (
    <Section title="Trash" description="Deleted things stay here until you restore them.">
      {trash.data && trash.data.length === 0 && (
        <Text size="sm" c="dimmed">
          The trash is empty.
        </Text>
      )}
      {trash.data && trash.data.length > 0 && (
        <Table>
          <Table.Tbody>
            {trash.data.map((t) => (
              <Table.Tr key={`${t.type}:${t.id}`}>
                <Table.Td>
                  <Text size="sm">{t.name ?? '(no name)'}</Text>
                  <Text size="xs" c="dimmed">
                    {TYPE_LABELS[t.type] ?? t.type.replace(/_/g, ' ')}
                    {t.childCount ? ` and ${t.childCount} item${t.childCount === 1 ? '' : 's'} in it` : ''} · deleted{' '}
                    {new Date(t.deletedAt).toLocaleDateString()}
                  </Text>
                </Table.Td>
                <Table.Td w={100}>
                  {canEdit && (
                    <Button size="xs" variant="default" onClick={() => restore(t)}>
                      Restore
                    </Button>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Section>
  );
}
