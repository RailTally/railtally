// Import preview: the rows the import would make, each with an Import tick box, so a row can be
// left out without editing the spreadsheet (2026-12-11). Unticking re-runs the preview.

import { Badge, Checkbox, ScrollArea, Table, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n/index.ts';
import { formatMoney } from '../lib/money.ts';

/** A list entry a planned row points at: an existing one, or one the import will add. */
export type RefPick = { id: string } | { new: string } | null;

export interface PreviewRow {
  row: number;
  skip: string | null;
  /** Unticked in the preview (can be ticked again), rather than skipped for having nothing to go on. */
  skippedByYou?: boolean;
  productName: string;
  manufacturer: RefPick;
  carType: RefPick;
  roadName: RefPick;
  catalogNumber: string | null;
  productLine: string | null;
  roadNumber: string | null;
  status: string;
  costMinor: number | null;
  notes: string | null;
  warnings: string[];
}

type Named = { id: string; name: string }[] | undefined;

export function refName(pick: RefPick, rows: Named): string {
  if (!pick) return '';
  if ('new' in pick) return i18n.t('import:page.isNew', { name: pick.new });
  return rows?.find((r) => r.id === pick.id)?.name ?? '';
}

export function ImportPreviewRows({
  rows,
  currency,
  names,
  busy,
  onInclude,
}: {
  rows: PreviewRow[];
  currency: string;
  names: { manufacturer: Named; carType: Named; roadName: Named };
  /** A preview is on its way: no ticking until it's back. */
  busy: boolean;
  onInclude: (row: number, include: boolean) => void;
}) {
  const { t } = useTranslation('import');
  const hasCarTypes = rows.some((r) => r.carType);
  return (
    <>
      <Text size="xs" c="dimmed">
        {t('page.untickHint')}
      </Text>
      <ScrollArea h={360} type="auto">
        <Table stickyHeader>
          <Table.Thead>
            <Table.Tr>
              <Table.Th w={40}>{t('page.col.import')}</Table.Th>
              <Table.Th>{t('page.col.row')}</Table.Th>
              <Table.Th>{t('page.col.manufacturer')}</Table.Th>
              <Table.Th>{t('page.col.model')}</Table.Th>
              {hasCarTypes && <Table.Th>{t('page.col.carType')}</Table.Th>}
              <Table.Th>{t('page.col.productLine')}</Table.Th>
              <Table.Th>{t('page.col.catalog')}</Table.Th>
              <Table.Th>{t('page.col.roadName')}</Table.Th>
              <Table.Th>{t('page.col.roadNumber')}</Table.Th>
              <Table.Th>{t('page.col.cost')}</Table.Th>
              <Table.Th>{t('page.col.notes')}</Table.Th>
              <Table.Th>{t('page.col.warnings')}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((r) => (
              // Skipped rows in the readable grey, not faded (WD-21): their reason must stay legible.
              <Table.Tr key={r.row} data-skipped={r.skip ? true : undefined} c={r.skip ? 'dimmed' : undefined}>
                <Table.Td>
                  <Checkbox
                    aria-label={t('page.includeRow', { row: r.row })}
                    checked={!r.skip}
                    // A row with nothing to identify it can't be imported, ticked or not.
                    disabled={busy || (r.skip !== null && !r.skippedByYou)}
                    onChange={(e) => onInclude(r.row, e.currentTarget.checked)}
                  />
                </Table.Td>
                <Table.Td>{r.row}</Table.Td>
                <Table.Td>{refName(r.manufacturer, names.manufacturer)}</Table.Td>
                <Table.Td>{r.productName}</Table.Td>
                {hasCarTypes && <Table.Td>{refName(r.carType, names.carType)}</Table.Td>}
                <Table.Td>{r.productLine}</Table.Td>
                <Table.Td>{r.catalogNumber}</Table.Td>
                <Table.Td>{refName(r.roadName, names.roadName)}</Table.Td>
                <Table.Td>{r.roadNumber}</Table.Td>
                <Table.Td>{r.costMinor === null ? '—' : formatMoney(r.costMinor, currency)}</Table.Td>
                <Table.Td>
                  <Text size="xs" lineClamp={2}>
                    {r.notes}
                  </Text>
                </Table.Td>
                <Table.Td>
                  {r.skip && (
                    <Badge size="xs" color="gray">
                      {t('page.skippedBadge')}
                    </Badge>
                  )}
                  <Text size="xs" c={r.skip ? 'dimmed' : 'brass'}>
                    {r.skip ?? r.warnings.join(' ')}
                  </Text>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </ScrollArea>
    </>
  );
}
