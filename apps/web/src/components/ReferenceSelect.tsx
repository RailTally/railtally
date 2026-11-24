// A searchable dropdown over one reference list that can also add a new entry ("smart
// dropdowns that learn new entries", roadmap 1.18). Typing a name that isn't there offers
// "Add …"; road names ask for their kind first, locations start as "storage".

import { Button, Group, Modal, Select, type SelectProps, Stack, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { type RefRow, useReferenceList } from '../lib/queries.ts';

const ADD = '__add__:';

/** Extra fields a kind needs when created from a dropdown, beyond its name. */
const CREATE_DEFAULTS: Record<string, Record<string, unknown>> = {
  location: { kind: 'storage' },
};

interface Props extends Omit<SelectProps, 'data' | 'value' | 'onChange'> {
  collectionId: string;
  kind: string;
  value: string | null | undefined;
  onChange: (id: string | null) => void;
  /** Only makers/lines for "My scales" (the setting). */
  mine?: boolean;
  /** Product lines: only this maker's, and new ones are created under it. */
  manufacturerId?: string | null;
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
  creatable = true,
  ...rest
}: Props) {
  const queryClient = useQueryClient();
  const list = useReferenceList(collectionId, kind, { mine, manufacturerId });
  const [search, setSearch] = useState('');
  const [askRoad, setAskRoad] = useState<string | null>(null);
  const canCreate = creatable && kind !== 'scale' && (kind !== 'product_line' || !!manufacturerId);

  const rows = list.data ?? [];
  const data = rows.map((r) => ({ value: r.id, label: r.name }));
  // Keep a selected entry visible even when the "My scales" filter would hide it.
  if (value && !rows.some((r) => r.id === value)) data.unshift({ value, label: '(current selection)' });
  const typed = search.trim();
  const exists = rows.some((r) => r.name.toLowerCase() === typed.toLowerCase());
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

const ROAD_KINDS = [
  { value: 'class1', label: 'Class I' },
  { value: 'regional', label: 'Regional' },
  { value: 'shortline', label: 'Shortline' },
  { value: 'private_owner', label: 'Private owner / lessor' },
  { value: 'fictional', label: 'Fictional / freelanced' },
];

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
