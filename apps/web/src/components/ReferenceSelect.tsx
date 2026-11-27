// A searchable dropdown over one reference list that can also add a new entry ("smart
// dropdowns that learn new entries", roadmap 1.18). Typing a name that isn't there offers
// "Add …"; road names ask for their kind first, locations start as "storage".

import { Button, Group, Modal, type OptionsFilter, Select, type SelectProps, Stack, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { roadKindOptions } from '../lib/labels.ts';
import { type RefRow, refMatches, useReferenceList } from '../lib/queries.ts';

const ADD = '__add__:';

/** Extra fields a kind needs when created from a dropdown, beyond its name. */
const CREATE_DEFAULTS: Record<string, Record<string, unknown>> = {
  location: { kind: 'storage' },
  retailer: { kind: 'store' },
};

interface Props extends Omit<SelectProps, 'data' | 'value' | 'onChange'> {
  collectionId: string;
  kind: string;
  value: string | null | undefined;
  onChange: (id: string | null) => void;
  /** Only entries for "My scales" and "My regions" (the settings). */
  mine?: boolean;
  /** Product lines: only this maker's, and new ones are created under it. */
  manufacturerId?: string | null;
  /** Manufacturers: only those that make this category (untagged ones too). */
  category?: string | null;
  /** Allow adding new entries (default true; scales need more than a name). */
  creatable?: boolean;
}

export function ReferenceSelect({
  collectionId,
  kind,
  value,
  onChange,
  mine,
  manufacturerId,
  category,
  creatable = true,
  ...rest
}: Props) {
  const queryClient = useQueryClient();
  const list = useReferenceList(collectionId, kind, { mine, manufacturerId, category });
  const [search, setSearch] = useState('');
  const [askRoad, setAskRoad] = useState<string | null>(null);
  const canCreate = creatable && kind !== 'scale' && (kind !== 'product_line' || !!manufacturerId);

  const rows = list.data ?? [];
  const data = rows.map((r) => ({ value: r.id, label: r.name }));
  // Keep a selected entry visible, by name, even when "My scales" / "My regions" hides it
  // (the unfiltered list is only fetched in that case).
  const hiddenSelection = Boolean(mine && value && list.data && !rows.some((r) => r.id === value));
  const unfiltered = useReferenceList(collectionId, kind, { manufacturerId, category, enabled: hiddenSelection });
  if (value && !rows.some((r) => r.id === value)) {
    const label = unfiltered.data?.find((r) => r.id === value)?.name ?? '(current selection)';
    data.unshift({ value, label });
  }
  const typed = search.trim();
  // A typed reporting mark ("NATX") counts as existing too, so it isn't offered as a new entry.
  const exists = rows.some(
    (r) =>
      r.name.toLowerCase() === typed.toLowerCase() ||
      (typeof r.reportingMark === 'string' && r.reportingMark.toLowerCase() === typed.toLowerCase()),
  );
  // Search by other names and reporting marks as well as the shown name.
  const byId = new Map(rows.map((r) => [r.id, r]));
  const filter: OptionsFilter = ({ options, search: text }) =>
    options.filter((o) => {
      if (!('value' in o)) return true;
      if (o.value.startsWith(ADD)) return true;
      const row = byId.get(o.value);
      return row ? refMatches(row, text) : o.label.toLowerCase().includes(text.trim().toLowerCase());
    });
  if (canCreate && typed && !exists) data.push({ value: `${ADD}${typed}`, label: `Add "${typed}"` });

  const create = async (name: string, extra: Record<string, unknown> = {}) => {
    try {
      const row = await api<RefRow>(inCollection(collectionId, `/reference/${kind}`), {
        method: 'POST',
        body: { name, ...CREATE_DEFAULTS[kind], ...(manufacturerId ? { manufacturerId } : {}), ...extra },
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'reference', kind] });
      onChange(row.id);
      setSearch('');
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Could not add it.' });
    }
  };

  return (
    <>
      <Select
        searchable
        clearable
        data={data}
        filter={filter}
        value={value ?? null}
        searchValue={search}
        onSearchChange={setSearch}
        nothingFoundMessage={list.isPending ? 'Loading…' : 'Nothing found'}
        onChange={(v) => {
          if (v?.startsWith(ADD)) {
            const name = v.slice(ADD.length);
            if (kind === 'road_name') setAskRoad(name);
            else void create(name);
            return;
          }
          onChange(v);
        }}
        {...rest}
      />
      {askRoad !== null && (
        <NewRoadName
          name={askRoad}
          onCancel={() => setAskRoad(null)}
          onSave={async (extra) => {
            await create(askRoad, extra);
            setAskRoad(null);
          }}
        />
      )}
    </>
  );
}

const ROAD_KINDS = roadKindOptions();

function NewRoadName({
  name,
  onCancel,
  onSave,
}: {
  name: string;
  onCancel: () => void;
  onSave: (extra: Record<string, unknown>) => Promise<void>;
}) {
  const [kind, setKind] = useState<string | null>('fictional');
  const [mark, setMark] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal opened onClose={onCancel} title={`Add road name "${name}"`}>
      <Stack>
        <Select label="Kind" data={ROAD_KINDS} value={kind} onChange={setKind} allowDeselect={false} />
        <TextInput
          label="Reporting mark"
          placeholder="ATSF"
          value={mark}
          onChange={(e) => setMark(e.currentTarget.value.toUpperCase())}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await onSave({ kind, ...(mark.trim() ? { reportingMark: mark.trim() } : {}) });
              setBusy(false);
            }}
          >
            Add road name
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
