// A searchable dropdown over one reference list that can also add a new entry ("smart
// dropdowns that learn new entries", roadmap 1.18). Typing a name that isn't there offers
// "Add …" and picks the new entry straight away, so nobody has to leave the form to fix a
// list (every list dropdown on the item form and bulk edit, decided 2026-11-27).
//  - Road names ask for their kind (and mark) first; scales ask for ratio and gauge, which a
//    scale can't do without; locations start as "storage", retailers as "store".
//  - `parentId` / `topLevel` split one list into main entries and sub-entries (car type and
//    sub-type); a sub-entry added here goes under the chosen parent.

import {
  Button,
  Group,
  Modal,
  MultiSelect,
  type MultiSelectProps,
  NumberInput,
  type OptionsFilter,
  Select,
  type SelectProps,
  Stack,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n/index.ts';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { roadKindOptions } from '../lib/labels.ts';
import { type RefRow, refMatches, useReferenceList } from '../lib/queries.ts';

const ADD = '__add__:';

/** Extra fields a kind needs when created from a dropdown, beyond its name. */
const CREATE_DEFAULTS: Record<string, Record<string, unknown>> = {
  location: { kind: 'storage' },
  retailer: { kind: 'store' },
};

/** Kinds that need a few more answers before they can be created. */
type Asking = { kind: 'road_name' | 'scale'; name: string } | null;

function useCreateEntry(collectionId: string, kind: string, scope: Record<string, unknown>) {
  const queryClient = useQueryClient();
  return async (name: string, extra: Record<string, unknown> = {}): Promise<RefRow | null> => {
    try {
      const row = await api<RefRow>(inCollection(collectionId, `/reference/${kind}`), {
        method: 'POST',
        body: { name, ...CREATE_DEFAULTS[kind], ...scope, ...extra },
      });
      await queryClient.invalidateQueries({ queryKey: [collectionId, 'reference', kind] });
      return row;
    } catch (err) {
      notifications.show({ color: 'red', message: err instanceof ApiError ? err.message : i18n.t('common:addFailed') });
      return null;
    }
  };
}

/** "Add …" is offered unless the typed text already names an entry (or its reporting mark). */
function typedIsNew(rows: RefRow[], typed: string): boolean {
  const t = typed.toLowerCase();
  return (
    !!typed &&
    !rows.some(
      (r) => r.name.toLowerCase() === t || (typeof r.reportingMark === 'string' && r.reportingMark.toLowerCase() === t),
    )
  );
}

function matchFilter(rows: RefRow[]): OptionsFilter {
  // Search by other names and reporting marks as well as the shown name.
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ({ options, search: text }) =>
    options.filter((o) => {
      if (!('value' in o)) return true;
      if (o.value.startsWith(ADD)) return true;
      const row = byId.get(o.value);
      return row ? refMatches(row, text) : o.label.toLowerCase().includes(text.trim().toLowerCase());
    });
}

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
  /** Only sub-entries of this entry (car sub-types); new ones are created under it. */
  parentId?: string | null;
  /** Only main entries (no parent), e.g. car types without their sub-types. */
  topLevel?: boolean;
  /** Allow adding new entries (default true). */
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
  parentId,
  topLevel,
  creatable = true,
  ...rest
}: Props) {
  const list = useReferenceList(collectionId, kind, { mine, manufacturerId, category });
  const [search, setSearch] = useState('');
  const [asking, setAsking] = useState<Asking>(null);
  const canCreate = creatable && (kind !== 'product_line' || !!manufacturerId) && parentId !== null;
  const create = useCreateEntry(collectionId, kind, {
    ...(manufacturerId ? { manufacturerId } : {}),
    ...(parentId ? { parentId } : {}),
  });

  const rows = (list.data ?? []).filter((r) =>
    parentId !== undefined ? r.parentId === parentId : topLevel ? !r.parentId : true,
  );
  const data = rows.map((r) => ({ value: r.id, label: r.name }));
  // Keep a selected entry visible, by name, even when it's hidden or filtered out by
  // "My scales" / "My regions" (the full list is only fetched in that case).
  const missing = Boolean(value && list.data && !rows.some((r) => r.id === value));
  const everything = useReferenceList(collectionId, kind, { manufacturerId, category, hidden: true, enabled: missing });
  if (value && !rows.some((r) => r.id === value)) {
    const label = everything.data?.find((r) => r.id === value)?.name ?? i18n.t('common:currentSelection');
    data.unshift({ value, label });
  }
  const typed = search.trim();
  if (canCreate && typedIsNew(list.data ?? [], typed))
    data.push({ value: `${ADD}${typed}`, label: i18n.t('common:addTyped', { text: typed }) });

  const finish = async (name: string, extra?: Record<string, unknown>) => {
    const row = await create(name, extra);
    if (row) {
      onChange(row.id);
      setSearch('');
    }
  };

  return (
    <>
      <Select
        searchable
        clearable
        data={data}
        filter={matchFilter(rows)}
        value={value ?? null}
        searchValue={search}
        onSearchChange={setSearch}
        nothingFoundMessage={list.isPending ? i18n.t('common:loading') : i18n.t('common:nothingFound')}
        onChange={(v) => {
          if (v?.startsWith(ADD)) {
            const name = v.slice(ADD.length);
            if (kind === 'road_name' || kind === 'scale') setAsking({ kind, name });
            else void finish(name);
            return;
          }
          onChange(v);
        }}
        {...rest}
      />
      {asking?.kind === 'road_name' && (
        <NewRoadName
          name={asking.name}
          onCancel={() => setAsking(null)}
          onSave={async (extra) => {
            await finish(asking.name, extra);
            setAsking(null);
          }}
        />
      )}
      {asking?.kind === 'scale' && (
        <NewScale
          name={asking.name}
          onCancel={() => setAsking(null)}
          onSave={async (extra) => {
            await finish(asking.name, extra);
            setAsking(null);
          }}
        />
      )}
    </>
  );
}

/** Tags (or any list) as a multi-pick that can add a new entry by typing it. */
export function ReferenceMultiSelect({
  collectionId,
  kind,
  value,
  onChange,
  ...rest
}: Omit<MultiSelectProps, 'data' | 'value' | 'onChange'> & {
  collectionId: string;
  kind: string;
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const list = useReferenceList(collectionId, kind);
  const [search, setSearch] = useState('');
  const create = useCreateEntry(collectionId, kind, {});
  const rows = list.data ?? [];
  const data = rows.map((r) => ({ value: r.id, label: r.name }));
  const typed = search.trim();
  if (typedIsNew(rows, typed))
    data.push({ value: `${ADD}${typed}`, label: i18n.t('common:addTyped', { text: typed }) });
  return (
    <MultiSelect
      searchable
      data={data}
      filter={matchFilter(rows)}
      value={value}
      searchValue={search}
      onSearchChange={setSearch}
      nothingFoundMessage={list.isPending ? i18n.t('common:loading') : i18n.t('common:nothingFound')}
      onChange={async (ids) => {
        const adding = ids.find((v) => v.startsWith(ADD));
        if (!adding) {
          onChange(ids);
          return;
        }
        const row = await create(adding.slice(ADD.length));
        setSearch('');
        onChange(ids.filter((v) => v !== adding).concat(row ? [row.id] : []));
      }}
      {...rest}
    />
  );
}

function NewRoadName({
  name,
  onCancel,
  onSave,
}: {
  name: string;
  onCancel: () => void;
  onSave: (extra: Record<string, unknown>) => Promise<void>;
}) {
  const { t } = useTranslation(['lists', 'common']);
  const [kind, setKind] = useState<string | null>('fictional');
  const [mark, setMark] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal opened onClose={onCancel} title={t('select.addRoadTitle', { name })}>
      <Stack>
        <Select
          label={t('select.kind')}
          data={roadKindOptions()}
          value={kind}
          onChange={setKind}
          allowDeselect={false}
        />
        <TextInput
          label={t('select.mark')}
          placeholder={t('select.markPlaceholder')}
          value={mark}
          onChange={(e) => setMark(e.currentTarget.value.toUpperCase())}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            {t('common:cancel')}
          </Button>
          <Button
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await onSave({ kind, ...(mark.trim() ? { reportingMark: mark.trim() } : {}) });
              setBusy(false);
            }}
          >
            {t('select.addRoad')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** A scale needs its ratio and track gauge as well as a name (On30 is 1:48 on 16.5 mm). */
function NewScale({
  name,
  onCancel,
  onSave,
}: {
  name: string;
  onCancel: () => void;
  onSave: (extra: Record<string, unknown>) => Promise<void>;
}) {
  const { t } = useTranslation(['lists', 'common']);
  const [ratio, setRatio] = useState<number | string>('');
  const [gauge, setGauge] = useState<number | string>('');
  const [busy, setBusy] = useState(false);
  const ok = Number(ratio) > 0 && Number.isInteger(Number(ratio)) && Number(gauge) > 0;
  return (
    <Modal opened onClose={onCancel} title={t('select.addScaleTitle', { name })}>
      <Stack>
        <NumberInput
          label={t('select.ratio')}
          placeholder={t('select.ratioPlaceholder')}
          description={t('select.ratioHint')}
          min={1}
          allowDecimal={false}
          value={ratio}
          onChange={setRatio}
        />
        <NumberInput
          label={t('select.gauge')}
          placeholder={t('select.gaugePlaceholder')}
          description={t('select.gaugeHint')}
          min={0.1}
          decimalScale={2}
          value={gauge}
          onChange={setGauge}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            {t('common:cancel')}
          </Button>
          <Button
            loading={busy}
            disabled={!ok}
            onClick={async () => {
              setBusy(true);
              await onSave({ ratio: Number(ratio), gaugeMm: Number(gauge) });
              setBusy(false);
            }}
          >
            {t('select.addScale')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
