// Import preview: each different text in the sheet's Category, Status and DCC columns with what
// RailTally reads it as, so a sheet's own words ("Got it", "Shed") can be given a meaning.

import { Button, Group, Paper, Select, SimpleGrid, Text } from '@mantine/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LABELS } from '../lib/items.ts';
import { CATEGORY_LABELS, categoryOptions, STATUS_LABELS } from '../lib/labels.ts';
import type { Category } from '../lib/queries.ts';

export type ListField = 'category' | 'status' | 'dccStatus';
export interface ListValue {
  field: ListField;
  raw: string;
  count: number;
  value: string | null;
  how: 'chosen' | 'guessed' | 'unknown';
}

/** The choices a list column's text can mean, in the current language. */
const listChoices = (field: ListField): { value: string; label: string }[] => {
  if (field === 'category') return categoryOptions();
  if (field === 'status') {
    return (['owned', 'preordered', 'wishlist', 'draft'] as const).map((s) => ({ value: s, label: STATUS_LABELS[s] }));
  }
  return Object.entries(LABELS.dccStatus).map(([value, label]) => ({ value, label }));
};

const LIST_FIELDS: ListField[] = ['category', 'status', 'dccStatus'];
const NONE = '__none';

/**
 * Each different text in the sheet's Category, Status and DCC columns with what RailTally reads
 * it as; the not-understood ones first, opened, the rest behind a toggle.
 */
export function ListValues({
  values,
  defaults,
  onPick,
}: {
  values: ListValue[];
  defaults: { category: Category; status: 'owned' | 'preordered' | 'wishlist' | 'draft' };
  onPick: (field: ListField, raw: string, value: string | null) => void;
}) {
  const { t } = useTranslation('import');
  const unknown = values.filter((v) => v.how === 'unknown').length;
  const [showAll, setShowAll] = useState(false);
  const shown = (showAll ? values : values.filter((v) => v.how === 'unknown'))
    .slice()
    .sort((a, b) => LIST_FIELDS.indexOf(a.field) - LIST_FIELDS.indexOf(b.field) || b.count - a.count);
  const noneLabel = (field: ListField) =>
    field === 'category'
      ? t('page.listDefault', { value: CATEGORY_LABELS[defaults.category] })
      : field === 'status'
        ? t('page.listDefault', { value: STATUS_LABELS[defaults.status] })
        : t('page.listEmpty');
  return (
    <Paper withBorder p="sm" radius="md">
      <Text fw={500} size="sm" mb={4}>
        {unknown > 0 ? t('page.listUnknown', { count: unknown }) : t('page.listValues')}
      </Text>
      <Text size="xs" c="dimmed" mb="xs">
        {t('page.listValuesHint')}
      </Text>
      {shown.length > 0 && (
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs" mb="xs">
          {shown.map((v) => (
            <Group key={`${v.field}:${v.raw}`} gap="xs" wrap="nowrap">
              <Text size="sm" style={{ flex: 1 }} lineClamp={2} title={v.raw}>
                <Text span c="dimmed" size="xs">
                  {t('page.listLine', { field: t(`page.listField.${v.field}`), count: v.count })}{' '}
                </Text>
                {v.raw}
              </Text>
              <Select
                size="xs"
                w={200}
                aria-label={t('page.listMeans', { text: v.raw })}
                data={[{ value: NONE, label: noneLabel(v.field) }, ...listChoices(v.field)]}
                // Not understood: nothing shown as chosen, so choosing the default is a choice too
                // (Antigravity review 2026-12-10).
                value={v.how === 'unknown' ? null : (v.value ?? NONE)}
                placeholder={t('page.listChoose')}
                error={v.how === 'unknown' ? true : undefined}
                onChange={(next) => {
                  if (!next) return;
                  const value = next === NONE ? null : next;
                  if (value !== v.value || v.how !== 'chosen') onPick(v.field, v.raw, value);
                }}
                allowDeselect={false}
              />
            </Group>
          ))}
        </SimpleGrid>
      )}
      {values.length > unknown && (
        <Button variant="subtle" size="compact-xs" onClick={() => setShowAll((s) => !s)}>
          {showAll ? t('page.listHideKnown') : t('page.listShowAll', { count: values.length })}
        </Button>
      )}
    </Paper>
  );
}
