// Preview for "Update existing items" (decided 2026-11-27): which items each row matched (by
// RailTally ID), what would change on each (before → after), rows that can't be matched,
// and columns an update leaves alone.

import { Alert, Badge, Paper, SimpleGrid, Stack, Table, Text } from '@mantine/core';
import { IconInfoCircle } from '@tabler/icons-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

export interface UpdatePlan {
  mode: 'update';
  rows: {
    row: number;
    itemId: string | null;
    label: string | null;
    changes: { field: string; label: string; before: string | null; after: string }[];
    problem: string | null;
    warnings: string[];
  }[];
  readOnlyColumns: { column: string; field: string; label: string }[];
  counts: { rows: number; matched: number; changed: number; changes: number; problems: number };
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <Paper withBorder p="sm" radius="md">
      <Text size="xs" c="dimmed" tt="uppercase">
        {label}
      </Text>
      <Text fw={700} size="xl">
        {value}
      </Text>
    </Paper>
  );
}

export function ImportUpdatePreview({ plan }: { plan: UpdatePlan }) {
  const { t } = useTranslation('import');
  const [showAll, setShowAll] = useState(false);
  const changed = plan.rows.filter((r) => r.changes.length > 0);
  const problems = plan.rows.filter((r) => r.problem);
  const warned = plan.rows.filter((r) => !r.problem && r.warnings.length > 0);
  const shown = showAll ? changed : changed.slice(0, 50);
  return (
    <Stack gap="sm">
      <SimpleGrid cols={{ base: 2, sm: 4 }}>
        <Stat label={t('update.rows')} value={plan.counts.rows} />
        <Stat label={t('update.matched')} value={plan.counts.matched} />
        <Stat label={t('update.changed')} value={plan.counts.changed} />
        <Stat label={t('update.problems')} value={plan.counts.problems} />
      </SimpleGrid>
      <Alert color="gray" variant="light" icon={<IconInfoCircle size={18} />} py={6}>
        <Text size="sm">
          {t('update.matchNote')}
          {plan.readOnlyColumns.length > 0 &&
            t('update.readOnly', { columns: plan.readOnlyColumns.map((c) => c.label).join(', ') })}
        </Text>
      </Alert>
      {problems.length > 0 && (
        <Paper withBorder p="sm" radius="md">
          <Text fw={500} size="sm" mb={4}>
            {t('update.unused', { count: problems.length })}
          </Text>
          <Stack gap={2}>
            {problems.slice(0, 30).map((r) => (
              <Text key={r.row} size="sm">
                {t('update.rowProblem', { row: r.row, problem: r.problem })}
              </Text>
            ))}
          </Stack>
        </Paper>
      )}
      {changed.length === 0 ? (
        <Text size="sm">{t('update.nothing')}</Text>
      ) : (
        <Paper withBorder radius="md">
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={60}>{t('update.row')}</Table.Th>
                <Table.Th>{t('update.item')}</Table.Th>
                <Table.Th>{t('update.changes')}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {shown.map((r) => (
                <Table.Tr key={r.row}>
                  <Table.Td>{r.row}</Table.Td>
                  <Table.Td>
                    <Text size="sm">{r.label}</Text>
                  </Table.Td>
                  <Table.Td>
                    <Stack gap={2}>
                      {r.changes.map((c) => (
                        <Text key={c.field} size="sm">
                          <Trans
                            t={t}
                            i18nKey="update.change"
                            values={{ label: c.label, before: c.before ?? t('update.blank'), after: c.after }}
                            components={{ dim: <span style={{ color: 'var(--mantine-color-dimmed)' }} />, b: <b /> }}
                          />
                        </Text>
                      ))}
                      {r.warnings.map((w) => (
                        <Text key={w} size="xs" c="brass.8">
                          {w}
                        </Text>
                      ))}
                    </Stack>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          {changed.length > shown.length && (
            <Text size="sm" p="sm">
              {t('update.more', { count: changed.length - shown.length })}{' '}
              <Badge component="button" variant="light" onClick={() => setShowAll(true)} style={{ cursor: 'pointer' }}>
                {t('update.showAll')}
              </Badge>
            </Text>
          )}
        </Paper>
      )}
      {warned.filter((r) => r.changes.length === 0).length > 0 && (
        <Paper withBorder p="sm" radius="md">
          <Text fw={500} size="sm" mb={4}>
            {t('update.leftAlone')}
          </Text>
          <Stack gap={2}>
            {warned
              .filter((r) => r.changes.length === 0)
              .slice(0, 30)
              .flatMap((r) =>
                r.warnings.map((w) => (
                  <Text key={`${r.row}-${w}`} size="sm">
                    {t('update.rowWarning', { row: r.row, label: r.label, warning: w })}
                  </Text>
                )),
              )}
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
