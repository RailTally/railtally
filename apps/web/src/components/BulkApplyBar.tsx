// The bar above the bulk edit table: choose a field and a value, tick items in the table, then
// Apply sets it on all of them (decided 2026-12-17, so moving a shelf of cars to a new
// location is one step instead of one cell per car). Saves go one item at a time through the
// same item save as the cells; a version clash or refusal on one item doesn't stop the rest.

import { Button, type ComboboxData, Group, NumberInput, Paper, SegmentedControl, Select, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { DisplayUnit } from '@railtally/core/units';
import type { ConditionScale } from '@railtally/shared';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, inCollection } from '../lib/api.ts';
import { APPLY_FIELDS, type ApplyField, type BulkRow, NO_SUB_TYPE, planBulkApply } from '../lib/bulk-apply.ts';
import type { RefRow } from '../lib/queries.ts';
import { ReferenceSelect } from './ReferenceSelect.tsx';

const REF_KIND: Partial<Record<ApplyField, string>> = {
  location: 'location',
  carType: 'car_type',
  coupler: 'coupler_type',
  wheels: 'wheel_type',
  axle: 'axle_length',
};

export function BulkApplyBar({
  collectionId,
  selected,
  scale,
  carTypes,
  condition,
  lengthUnit,
  lengthLabel,
  onClearSelection,
  onApplied,
}: {
  collectionId: string;
  /** The ticked rows, as the table shows them now. */
  selected: BulkRow[];
  scale: ConditionScale;
  /** The full car type list (hidden ones too), or null while it loads or if it failed. */
  carTypes: RefRow[] | null;
  condition: { value: string; label: string }[];
  /** Scale feet or scale metres, following the collection's Units, like the table's column. */
  lengthUnit: DisplayUnit;
  /** That unit's name on screen ("scale ft"). */
  lengthLabel: string;
  onClearSelection: () => void;
  /** Called once after a run, so the table can reload. */
  onApplied: () => Promise<void>;
}) {
  const { t } = useTranslation('items');
  const [field, setField] = useState<ApplyField>('location');
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);

  // Sub-types under their car type's name; hidden ones left out, like the item form.
  const subTypes = useMemo((): ComboboxData => {
    const all = carTypes ?? [];
    const groups = all
      .filter((c) => !c.parentId && !c.hidden)
      .map((main) => ({
        group: main.name,
        items: all
          .filter((c) => c.parentId === main.id && !c.hidden)
          .map((c) => ({ value: c.id, label: c.name }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      }))
      .filter((g) => g.items.length > 0)
      .sort((a, b) => a.group.localeCompare(b.group));
    return [{ value: NO_SUB_TYPE, label: t('bulk.apply.noSubType') }, ...groups];
  }, [carTypes, t]);
  // Car type and sub-type need the full list to tell a sub-type from another type.
  const needsTypes = field === 'carType' || field === 'subType';
  const lengthValue = field === 'length' && value !== null && value !== '' ? Number(value) : null;
  const valueReady = field === 'length' ? lengthValue !== null && lengthValue > 0 : !!value;

  const chooseField = (f: ApplyField) => {
    setField(f);
    setValue(f === 'forSale' ? 'yes' : null);
  };

  const apply = async () => {
    if (!value || !valueReady || selected.length === 0 || busy) return;
    if (needsTypes && !carTypes) return;
    // Length is typed as shown (scale ft or scale m) and stored in scale feet.
    const planned = lengthValue !== null ? String(lengthUnit.fromDisplay(lengthValue)) : value;
    const plan = planBulkApply(selected, field, planned, { scale, carTypes: carTypes ?? [] });
    let saved = 0;
    let failed = 0;
    setBusy({ done: 0, total: plan.changes.length });
    try {
      for (const { row, body } of plan.changes) {
        try {
          await api(inCollection(collectionId, `/items/${row.id}`), {
            method: 'PATCH',
            body: { version: row.version, ...body },
          });
          saved++;
        } catch {
          failed++;
        }
        setBusy({ done: saved + failed, total: plan.changes.length });
      }
      // Stay busy until the table has reloaded: a second Apply on the old rows would compare
      // against old values and send old versions.
      await onApplied();
    } finally {
      setBusy(null);
    }
    const parts = [t('bulk.apply.saved', { count: saved })];
    if (plan.unchanged) parts.push(t('bulk.apply.unchanged', { count: plan.unchanged }));
    if (plan.notApplicable) parts.push(t('bulk.apply.notApplicable', { count: plan.notApplicable }));
    if (failed) parts.push(t('bulk.apply.failed', { count: failed }));
    notifications.show({ color: failed ? 'red' : 'green', message: parts.join(' ') });
  };

  const kind = REF_KIND[field];
  const valueLabel = t('bulk.apply.value');
  return (
    <Paper withBorder p="sm" radius="md">
      <Group gap="sm" align="flex-end" wrap="wrap">
        <Select
          size="xs"
          w={160}
          label={t('bulk.apply.field')}
          data={APPLY_FIELDS.map((f) => ({ value: f, label: t(`bulk.apply.fields.${f}`) }))}
          value={field}
          onChange={(v) => v && chooseField(v as ApplyField)}
          allowDeselect={false}
        />
        {field === 'forSale' ? (
          <SegmentedControl
            size="xs"
            aria-label={valueLabel}
            value={value ?? 'yes'}
            onChange={setValue}
            data={[
              { value: 'yes', label: t('bulk.apply.forSaleYes') },
              { value: 'no', label: t('bulk.apply.forSaleNo') },
            ]}
          />
        ) : field === 'subType' ? (
          <Select
            size="xs"
            w={240}
            label={valueLabel}
            data={subTypes}
            value={value}
            onChange={setValue}
            searchable
            disabled={!carTypes}
          />
        ) : field === 'length' ? (
          <NumberInput
            size="xs"
            w={160}
            label={t('bulk.apply.lengthIn', { unit: lengthLabel })}
            value={value ?? ''}
            onChange={(v) => setValue(v === '' ? null : String(v))}
            min={0}
            decimalScale={lengthUnit.decimals}
            hideControls
          />
        ) : field === 'condition' ? (
          <Select size="xs" w={200} label={valueLabel} data={condition} value={value} onChange={setValue} searchable />
        ) : kind ? (
          <ReferenceSelect
            key={field}
            collectionId={collectionId}
            kind={kind}
            size="xs"
            w={220}
            label={valueLabel}
            {...(field === 'carType' ? { topLevel: true } : {})}
            value={value}
            onChange={setValue}
          />
        ) : null}
        <Button
          size="xs"
          onClick={apply}
          disabled={!valueReady || selected.length === 0 || (needsTypes && !carTypes)}
          loading={busy !== null}
        >
          {t('bulk.apply.button', { count: selected.length })}
        </Button>
        {selected.length > 0 && (
          <Button size="xs" variant="subtle" onClick={onClearSelection} disabled={busy !== null}>
            {t('bulk.apply.clear')}
          </Button>
        )}
        {busy && (
          <Text size="xs" c="dimmed" aria-live="polite">
            {t('bulk.apply.progress', { done: busy.done, total: busy.total })}
          </Text>
        )}
      </Group>
      <Text size="xs" c="dimmed" mt={6}>
        {field === 'forSale'
          ? t('bulk.apply.hintForSale')
          : field === 'subType'
            ? t('bulk.apply.hintSubType')
            : t('bulk.apply.hint')}
      </Text>
    </Paper>
  );
}
