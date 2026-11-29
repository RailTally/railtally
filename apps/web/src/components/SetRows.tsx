// The "what's in it" rows of a set (decided 2026-11-27), shared by the New set form and
// "Add to this set" on a set's page. One row per kind of thing in the box.

import { ActionIcon, Button, Group, NumberInput, Paper, Select, TextInput } from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import type { Dispatch, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { CATEGORY_LABELS, categoryOptions } from '../lib/labels.ts';
import type { Category } from '../lib/queries.ts';
import { ReferenceSelect } from './ReferenceSelect.tsx';

export interface SetRow {
  key: number;
  category: Category;
  name: string;
  catalogNumber: string;
  roadNameId: string | null;
  roadNumber: string;
  quantity: number;
  costWeight: number;
}

const ROAD_CATEGORIES: Category[] = ['locomotive', 'rolling_stock'];
/** Default cost share: a locomotive counts as three cars. */
export const setRowWeight = (c: Category) => (c === 'locomotive' ? 3 : 1);
let nextKey = 1;
export const newSetRow = (category: Category): SetRow => ({
  key: nextKey++,
  category,
  name: '',
  catalogNumber: '',
  roadNameId: null,
  roadNumber: '',
  quantity: category === 'track' ? 4 : 1,
  costWeight: setRowWeight(category),
});

/** Rows as the API's `contents` (leave out empty rows first). */
export function rowsToContents(rows: SetRow[]) {
  return rows.map((r) => ({
    category: r.category,
    name: r.name.trim(),
    catalogNumber: r.catalogNumber.trim() || null,
    roadNameId: ROAD_CATEGORIES.includes(r.category) ? r.roadNameId : null,
    roadNumber: ROAD_CATEGORIES.includes(r.category) ? r.roadNumber.trim() || null : null,
    quantity: r.quantity,
    ...(r.category === 'track' ? {} : { costWeight: r.costWeight }),
  }));
}

export function SetRowsEditor({
  collectionId,
  rows,
  setRows,
}: {
  collectionId: string;
  rows: SetRow[];
  setRows: Dispatch<SetStateAction<SetRow[]>>;
}) {
  const { t } = useTranslation('items');
  const update = (key: number, patch: Partial<SetRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <>
      {rows.map((r) => (
        <Paper key={r.key} withBorder p="xs" radius="sm">
          <Group align="flex-end" gap="xs" wrap="wrap">
            <Select
              label={t('setRows.type')}
              w={150}
              data={categoryOptions()}
              value={r.category}
              allowDeselect={false}
              onChange={(v) => {
                const category = (v ?? 'rolling_stock') as Category;
                update(r.key, { category, costWeight: setRowWeight(category) });
              }}
            />
            <TextInput
              label={t('setRows.name')}
              placeholder={t(
                r.category === 'locomotive' || r.category === 'track' || r.category === 'electronics'
                  ? `setRows.placeholder.${r.category}`
                  : 'setRows.placeholder.other',
              )}
              style={{ flex: '1 1 180px' }}
              value={r.name}
              onChange={(e) => update(r.key, { name: e.currentTarget.value })}
            />
            <TextInput
              label={t('setRows.catalog')}
              w={110}
              value={r.catalogNumber}
              onChange={(e) => update(r.key, { catalogNumber: e.currentTarget.value })}
            />
            {ROAD_CATEGORIES.includes(r.category) && (
              <>
                <ReferenceSelect
                  collectionId={collectionId}
                  kind="road_name"
                  label={t('setRows.roadName')}
                  mine
                  style={{ flex: '1 1 160px' }}
                  value={r.roadNameId}
                  onChange={(v) => update(r.key, { roadNameId: v })}
                />
                <TextInput
                  label={t('setRows.roadNumber')}
                  w={90}
                  value={r.roadNumber}
                  onChange={(e) => update(r.key, { roadNumber: e.currentTarget.value })}
                />
              </>
            )}
            <NumberInput
              label={r.category === 'track' ? t('setRows.pieces') : t('setRows.howMany')}
              w={90}
              min={1}
              max={500}
              value={r.quantity}
              onChange={(v) => update(r.key, { quantity: Math.max(1, Number(v) || 1) })}
            />
            {r.category !== 'track' && (
              <NumberInput
                label={t('setRows.costShare')}
                w={90}
                min={0}
                value={r.costWeight}
                onChange={(v) => update(r.key, { costWeight: Math.max(0, Number(v) || 0) })}
              />
            )}
            <ActionIcon
              variant="subtle"
              color="red"
              mb={4}
              aria-label={t('setRows.remove')}
              onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
            >
              <IconTrash size={16} />
            </ActionIcon>
          </Group>
        </Paper>
      ))}
      <Group gap="xs">
        {(['locomotive', 'rolling_stock', 'track', 'electronics'] as Category[]).map((c) => (
          <Button
            key={c}
            size="xs"
            variant="light"
            leftSection={<IconPlus size={14} />}
            onClick={() => setRows((rs) => [...rs, newSetRow(c)])}
          >
            {c === 'electronics' ? t('setRows.powerPack') : CATEGORY_LABELS[c]}
          </Button>
        ))}
      </Group>
    </>
  );
}
