// Create / edit one reference entry (a maker, road name, tag, location…), plus the merge
// dialog. Shared by the Lists and Locations screens. Fields beyond name/aliases/hidden/notes
// come from KIND_FIELDS; core validates everything again.

import {
  Alert,
  Button,
  Checkbox,
  Group,
  Modal,
  MultiSelect,
  NumberInput,
  Select,
  Stack,
  TagsInput,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { categoryOptions, roadKindOptions } from '../lib/labels.ts';
import { type RefRow, useReferenceList, useSettings } from '../lib/queries.ts';
import { RoadLookup } from './RoadLookup.tsx';

type Field =
  | { key: string; label: string; type: 'text'; placeholder?: string; upper?: boolean }
  | { key: string; label: string; type: 'number'; decimals?: boolean }
  | { key: string; label: string; type: 'select'; options: { value: string; label: string }[]; required?: boolean }
  | { key: string; label: string; type: 'scales' }
  | { key: string; label: string; type: 'categories' }
  | { key: string; label: string; type: 'manufacturer' }
  | { key: string; label: string; type: 'parent' };

export const ROAD_KINDS = roadKindOptions();
export const RETAILER_KINDS = [
  { value: 'store', label: 'Hobby shop' },
  { value: 'online', label: 'Online store' },
  { value: 'show_vendor', label: 'Train show vendor' },
  { value: 'private_party', label: 'Private seller' },
  { value: 'manufacturer_direct', label: 'Manufacturer direct' },
  { value: 'auction', label: 'Auction' },
];
export const LOCATION_KINDS = [
  { value: 'room', label: 'Room' },
  { value: 'storage', label: 'Storage (shelf, cabinet)' },
  { value: 'container', label: 'Container (box, case)' },
  { value: 'slot', label: 'Slot' },
  { value: 'layout', label: 'Layout' },
  { value: 'club', label: 'Club' },
];

export const KIND_FIELDS: Record<string, Field[]> = {
  scale: [
    { key: 'ratio', label: 'Ratio (1:x)', type: 'number' },
    { key: 'gaugeMm', label: 'Track gauge (mm)', type: 'number', decimals: true },
  ],
  manufacturer: [
    { key: 'country', label: 'Country (2 letters)', type: 'text', placeholder: 'US', upper: true },
    { key: 'website', label: 'Website', type: 'text', placeholder: 'https://…' },
    { key: 'scaleIds', label: 'Scales they make', type: 'scales' },
    { key: 'categories', label: 'Categories they make', type: 'categories' },
  ],
  product_line: [
    { key: 'manufacturerId', label: 'Manufacturer', type: 'manufacturer' },
    { key: 'scaleIds', label: 'Scales', type: 'scales' },
  ],
  road_name: [
    { key: 'kind', label: 'Kind', type: 'select', options: ROAD_KINDS, required: true },
    { key: 'reportingMark', label: 'Reporting mark', type: 'text', placeholder: 'ATSF', upper: true },
  ],
  retailer: [
    { key: 'kind', label: 'Kind', type: 'select', options: RETAILER_KINDS, required: true },
    { key: 'website', label: 'Website', type: 'text', placeholder: 'https://…' },
  ],
  location: [
    { key: 'kind', label: 'Kind', type: 'select', options: LOCATION_KINDS, required: true },
    { key: 'parentId', label: 'Inside', type: 'parent' },
  ],
  // One level of sub-types (decided 2026-11-27): 50' boxcar under Boxcar.
  car_type: [{ key: 'parentId', label: 'Sub-type of', type: 'parent' }],
};

const DEFAULTS: Record<string, Record<string, unknown>> = {
  road_name: { kind: 'regional' },
  retailer: { kind: 'store' },
  location: { kind: 'storage' },
};

export function RefEntryModal({
  collectionId,
  kind,
  kindLabel,
  entry,
  initial,
  onClose,
}: {
  collectionId: string;
  kind: string;
  kindLabel: string;
  /** null = create */
  entry: RefRow | null;
  /** Prefilled values for a new entry (e.g. parentId when adding a child location). */
  initial?: Record<string, unknown>;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const fields = KIND_FIELDS[kind] ?? [];
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    entry ? { ...entry } : { name: '', aliases: [], hidden: false, notes: '', ...DEFAULTS[kind], ...initial },
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [mergeInto, setMergeInto] = useState<string | null>(null);
  const settings = useSettings(collectionId);
  const scales = useReferenceList(collectionId, 'scale');
  const makers = useReferenceList(collectionId, 'manufacturer');
  const parents = useReferenceList(collectionId, kind, { hidden: true });
  const usage = useQuery({
    queryKey: [collectionId, 'reference', kind, entry?.id, 'usage'],
    queryFn: () => api<{ total: number }>(inCollection(collectionId, `/reference/${kind}/${entry?.id}/usage`)),
    enabled: Boolean(entry),
  });
  const set = (k: string, v: unknown) => setValues((s) => ({ ...s, [k]: v }));

  const save = async () => {
    if (!String(values.name ?? '').trim()) {
      setErrors({ name: 'Enter a name' });
      return;
    }
    const editable = ['name', 'aliases', 'hidden', 'notes', ...fields.map((f) => f.key)];
    const body: Record<string, unknown> = {};
    for (const k of editable) {
      if (kind === 'product_line' && k === 'manufacturerId' && entry) continue; // can't move lines
      let v = values[k];
      if (typeof v === 'string') v = v.trim() === '' ? null : v.trim();
      if (k === 'aliases' && !Array.isArray(v)) v = [];
      if ((k === 'scaleIds' || k === 'categories') && Array.isArray(v) && v.length === 0) v = null;
      if (entry && JSON.stringify(v ?? null) === JSON.stringify(entry[k] ?? null)) continue;
      if (!entry && (v === null || v === undefined)) continue;
      body[k] = v;
    }
    setBusy(true);
    try {
      if (entry) {
        await api(inCollection(collectionId, `/reference/${kind}/${entry.id}`), {
          method: 'PATCH',
          body: { version: entry.version, ...body },
        });
      } else {
        await api(inCollection(collectionId, `/reference/${kind}`), { method: 'POST', body });
      }
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'reference', kind] });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'items'] });
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(Object.fromEntries(Object.entries(err.fields).map(([k, v]) => [k, v[0] ?? 'invalid'])));
        notifications.show({ color: 'red', message: err.message });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened
      onClose={onClose}
      title={entry ? `Edit ${kindLabel.toLowerCase()}` : `Add ${kindLabel.toLowerCase()}`}
    >
      <Stack gap="sm">
        <TextInput
          label="Name"
          value={String(values.name ?? '')}
          onChange={(e) => set('name', e.currentTarget.value)}
          error={errors.name}
          data-autofocus
        />
        {fields.map((f) => {
          const v = values[f.key];
          switch (f.type) {
            case 'text':
              return (
                <TextInput
                  key={f.key}
                  label={f.label}
                  placeholder={f.placeholder}
                  value={typeof v === 'string' ? v : ''}
                  error={errors[f.key]}
                  onChange={(e) => set(f.key, f.upper ? e.currentTarget.value.toUpperCase() : e.currentTarget.value)}
                />
              );
            case 'number':
              return (
                <NumberInput
                  key={f.key}
                  label={f.label}
                  allowDecimal={Boolean(f.decimals)}
                  value={typeof v === 'number' ? v : ''}
                  error={errors[f.key]}
                  onChange={(n) => set(f.key, n === '' ? null : Number(n))}
                />
              );
            case 'select':
              return (
                <Select
                  key={f.key}
                  label={f.label}
                  data={f.options}
                  value={typeof v === 'string' ? v : null}
                  allowDeselect={!f.required}
                  error={errors[f.key]}
                  onChange={(s) => set(f.key, s)}
                />
              );
            case 'scales':
              return (
                <MultiSelect
                  key={f.key}
                  label={f.label}
                  description="Used by the My scales setting. Leave empty if unsure."
                  data={(scales.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
                  value={Array.isArray(v) ? (v as string[]) : []}
                  onChange={(s) => set(f.key, s)}
                  searchable
                />
              );
            case 'categories':
              return (
                <MultiSelect
                  key={f.key}
                  label={f.label}
                  description="The manufacturer dropdown on an item only offers makers tagged for its category. Leave empty to show it everywhere."
                  data={categoryOptions()}
                  value={Array.isArray(v) ? (v as string[]) : []}
                  onChange={(s) => set(f.key, s)}
                />
              );
            case 'manufacturer':
              return (
                <Select
                  key={f.key}
                  label={f.label}
                  data={(makers.data ?? []).map((m) => ({ value: m.id, label: m.name }))}
                  value={typeof v === 'string' ? v : null}
                  onChange={(s) => set(f.key, s)}
                  searchable
                  disabled={Boolean(entry)}
                  error={errors[f.key]}
                />
              );
            case 'parent':
              return (
                <Select
                  key={f.key}
                  label={f.label}
                  placeholder={kind === 'car_type' ? 'None (a main type)' : 'Top level'}
                  clearable
                  searchable
                  data={(parents.data ?? [])
                    .filter((p) => p.id !== entry?.id && (kind !== 'car_type' || !p.parentId))
                    .map((p) => ({ value: p.id, label: p.name }))}
                  value={typeof v === 'string' ? v : null}
                  onChange={(s) => set(f.key, s)}
                  error={errors[f.key]}
                />
              );
            default:
              return null;
          }
        })}
        <TagsInput
          label="Other names"
          description="Spellings that should find this entry (e.g. MTL for Micro-Trains). Press Enter after each."
          value={Array.isArray(values.aliases) ? (values.aliases as string[]) : []}
          onChange={(a) => set('aliases', a)}
        />
        <Textarea
          label="Notes"
          autosize
          minRows={1}
          value={String(values.notes ?? '')}
          onChange={(e) => set('notes', e.currentTarget.value)}
        />
        <Checkbox
          label="Hide from dropdowns"
          description="Keeps it on existing items but stops offering it for new ones."
          checked={Boolean(values.hidden)}
          onChange={(e) => set('hidden', e.currentTarget.checked)}
        />
        {kind === 'road_name' &&
          entry &&
          settings.data?.install.onlineLookup &&
          entry.kind !== 'fictional' &&
          entry.kind !== 'fantasy' && (
            <RoadLookup collectionId={collectionId} entry={entry} onApplied={onClose} onMerge={setMergeInto} />
          )}
        {entry && usage.data && (
          <Text size="xs" c="dimmed">
            Used {usage.data.total} time{usage.data.total === 1 ? '' : 's'}.
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={busy}>
            {entry ? 'Save' : 'Add'}
          </Button>
        </Group>
      </Stack>
      {entry && mergeInto && (
        <MergeModal
          collectionId={collectionId}
          kind={kind}
          entry={entry}
          initialInto={mergeInto}
          onMerged={onClose}
          onClose={() => setMergeInto(null)}
        />
      )}
    </Modal>
  );
}

export function MergeModal({
  collectionId,
  kind,
  entry,
  initialInto = null,
  onMerged,
  onClose,
}: {
  collectionId: string;
  kind: string;
  entry: RefRow;
  /** Preselected target (e.g. the railroad a lookup found already in your list). */
  initialInto?: string | null;
  /** After a successful merge (the merged-away entry no longer exists). */
  onMerged?: () => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const list = useReferenceList(collectionId, kind, { hidden: true });
  const [into, setInto] = useState<string | null>(initialInto);
  const [busy, setBusy] = useState(false);
  const target = list.data?.find((r) => r.id === into);
  return (
    <Modal opened onClose={onClose} title={`Merge "${entry.name}"`}>
      <Stack gap="sm">
        <Text size="sm">
          Use this when two entries are the same thing. Everything that uses "{entry.name}" moves to the entry you pick,
          and "{entry.name}" becomes one of its other names.
        </Text>
        <Select
          label="Merge into"
          searchable
          data={(list.data ?? []).filter((r) => r.id !== entry.id).map((r) => ({ value: r.id, label: r.name }))}
          value={into}
          onChange={setInto}
        />
        {target && (
          <Alert color="brass">
            "{entry.name}" will disappear and "{target.name}" takes its place everywhere. This can't be undone.
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button
            color="brass"
            disabled={!into}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api(inCollection(collectionId, `/reference/${kind}/${entry.id}/merge`), {
                  method: 'POST',
                  body: { intoId: into },
                });
                await queryClient.invalidateQueries({ queryKey: [collectionId] });
                notifications.show({ message: 'Merged' });
                onClose();
                onMerged?.();
              } catch (err) {
                notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : 'Failed' });
              } finally {
                setBusy(false);
              }
            }}
          >
            Merge
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
