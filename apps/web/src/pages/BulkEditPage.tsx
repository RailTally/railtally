// Bulk edit (decided 2026-11-27): the Items list (same tab and filters) as an editable table
// for working down a shelf: weight, length, car type and sub-type, couplers, wheels, axle
// length, location and condition. Each cell saves when you leave it (Enter moves down to
// the same column on the next item, for "car on the scale, type, next"). Weight is in ounces
// or grams, following the collection's Units setting, with a switch.

import {
  Anchor,
  Checkbox,
  Group,
  NumberInput,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { GRAMS_PER_OZ, scaleLengthUnit } from '@railtally/core/units';
import { type ConditionScale, conditionPickerValue } from '@railtally/shared';
import { IconArrowLeft, IconCheck } from '@tabler/icons-react';
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { BulkApplyBar } from '../components/BulkApplyBar.tsx';
import { LoadError } from '../components/LoadError.tsx';
import { Loading } from '../components/Loading.tsx';
import { ReferenceSelect } from '../components/ReferenceSelect.tsx';
import { ApiError, api, apiAllPages, inCollection } from '../lib/api.ts';
import type { BulkRow } from '../lib/bulk-apply.ts';
import { conditionOptions } from '../lib/condition.ts';
import { CATEGORY_LABELS, STATUS_VIEWS } from '../lib/labels.ts';
import { minorDigits } from '../lib/money.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { useReferenceList, useSettings } from '../lib/queries.ts';

type Unit = 'oz' | 'g';
const UNIT_KEY = 'railtally.bulkWeightUnit';

/** Moves focus to the same column on the next (or previous) row. */
function moveDown(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const el = e.currentTarget as HTMLElement;
  const col = el.dataset.col;
  const row = Number(el.dataset.row);
  const next = document.querySelector<HTMLElement>(`[data-col="${col}"][data-row="${row + (e.shiftKey ? -1 : 1)}"]`);
  if (next) next.focus();
  else el.blur();
}

export function BulkEditPage() {
  const { t } = useTranslation('items');
  usePageTitle(t('bulk.title'));
  const { collectionId = '' } = useParams();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const settings = useSettings(collectionId);
  const view = STATUS_VIEWS.find((v) => v.value === params.get('view')) ?? STATUS_VIEWS[0];
  const query = new URLSearchParams({ view: 'bulk' });
  if (view?.statuses.length) query.set('status', view.statuses.join(','));
  if (view?.forSale) query.set('forSale', 'true');
  for (const [k, p] of [
    ['category', 'category'],
    ['locationId', 'location'],
    ['tagId', 'tag'],
    ['seriesId', 'series'],
    // The owner filter of a club collection: without it, other members' items would be edited
    // too (Codex adversarial review of FS1).
    ['ownerMemberId', 'owner'],
    ['q', 'q'],
  ] as const) {
    const v = params.get(p);
    if (v) query.set(k, v);
  }
  const key = [collectionId, 'items', 'bulk', query.toString()];
  const list = useQuery({
    queryKey: key,
    queryFn: () => apiAllPages<BulkRow>(inCollection(collectionId, '/items'), query),
  });

  const metric = settings.data?.collection.units === 'metric';
  // Length follows the collection's Units; weight has its own oz/g switch here (scales differ).
  const length = scaleLengthUnit(metric ? 'metric' : 'imperial');
  const [unit, setUnit] = useState<Unit>('oz');
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(UNIT_KEY);
    } catch {}
    setUnit(saved === 'g' || saved === 'oz' ? saved : metric ? 'g' : 'oz');
  }, [metric]);
  const chooseUnit = (u: Unit) => {
    setUnit(u);
    try {
      localStorage.setItem(UNIT_KEY, u);
    } catch {}
  };

  const carTypes = useReferenceList(collectionId, 'car_type', { hidden: true });
  const scale = (settings.data?.settings['display.condition_scale'] ?? 'grade10') as ConditionScale;
  const [saved, setSaved] = useState<Record<string, number>>({});
  // Ticked items for the "Set for selected items" bar; shift-click ticks a run of rows.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // The last ticked row by id, so a reload or a shorter list can't shift the run's start.
  const lastPicked = useRef<string | null>(null);

  /** Saves one change; on a version clash, reloads the list and says so. */
  const save = async (row: BulkRow, body: Record<string, unknown>) => {
    try {
      const updated = await api<{ version: number }>(inCollection(collectionId, `/items/${row.id}`), {
        method: 'PATCH',
        body: { version: row.version, ...body },
      });
      queryClient.setQueryData<BulkRow[]>(key, (rows) =>
        rows?.map((r) =>
          r.id === row.id
            ? {
                ...r,
                version: updated.version,
                ...('locationId' in body ? { locationId: body.locationId as string | null } : {}),
                ...('conditionGrade' in body ? { conditionGrade: body.conditionGrade as number | null } : {}),
                // Unticking For sale clears the asking price (core, FS1).
                ...('forSale' in body
                  ? {
                      forSale: body.forSale as boolean,
                      ...(body.forSale ? {} : { askingPriceMinor: null, askingCurrency: null, saleNote: null }),
                    }
                  : {}),
                ...('askingPrice' in body
                  ? (() => {
                      const a = body.askingPrice as { amountMinor: number; currency: string } | null;
                      return { askingPriceMinor: a?.amountMinor ?? null, askingCurrency: a?.currency ?? null };
                    })()
                  : {}),
                equipment: body.equipment
                  ? ({ ...(r.equipment as object), ...(body.equipment as object) } as BulkRow['equipment'])
                  : r.equipment,
              }
            : r,
        ),
      );
      setSaved((s) => ({ ...s, [row.id]: Date.now() }));
      // Lists, item pages, reports, insurance and show mode read these fields too: invalidate the
      // collection like the item page does (a page already showing refetches, e.g. after Back
      // while this save was still on its way), but not this table, which has the saved values.
      void queryClient.invalidateQueries({
        queryKey: [collectionId],
        // Only this filter's table: another Bulk edit table (other filters) didn't get the
        // saved values and version, so it must reload too.
        predicate: (q) => q.queryHash !== hashKey(key),
      });
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof ApiError ? err.message : t('bulk.saveFailed'),
      });
      await queryClient.invalidateQueries({ queryKey: key });
    }
  };

  const rows = list.data ?? [];
  const backTo = `/c/${collectionId}/items?${params}`;
  const condition = conditionOptions(scale).map((o) => ({ value: String(o.value), label: o.label }));
  const pickedRows = rows.filter((r) => picked.has(r.id));
  const allPicked = rows.length > 0 && pickedRows.length === rows.length;
  const pick = (index: number, on: boolean, shift: boolean) => {
    const anchor = shift && lastPicked.current !== null ? rows.findIndex((r) => r.id === lastPicked.current) : -1;
    const from = anchor >= 0 ? Math.min(anchor, index) : index;
    const to = anchor >= 0 ? Math.max(anchor, index) : index;
    setPicked((p) => {
      const next = new Set(p);
      for (const r of rows.slice(from, to + 1)) {
        if (on) next.add(r.id);
        else next.delete(r.id);
      }
      return next;
    });
    lastPicked.current = rows[index]?.id ?? null;
  };
  const pickNone = () => {
    setPicked(new Set());
    lastPicked.current = null;
  };

  if (list.isError) return <LoadError error={list.error} retry={() => list.refetch()} />;
  // Each grid cell is read out as "<column>, <item>" (WD-9): the cells have no visible label.
  const columnNames: Record<string, string> = {
    weight: t('bulk.weight', { unit: unit === 'oz' ? t('bulk.oz') : t('bulk.g') }),
    length: t('bulk.length', { unit: metric ? t('bulk.lengthM') : t('bulk.lengthFt') }),
    type: t('bulk.carType'),
    sub: t('bulk.subType'),
    coupler: t('bulk.couplers'),
    wheels: t('bulk.wheels'),
    wheeldia: t('bulk.wheelIn'),
    axle: t('bulk.axle'),
    location: t('bulk.location'),
    condition: t('bulk.condition'),
    forSale: t('bulk.forSale'),
    asking: t('bulk.asking'),
  };
  const base = settings.data?.collection.baseCurrency ?? 'USD';
  return (
    <Stack gap="sm" pb="xl">
      <Anchor component={Link} to={backTo} size="sm">
        <Group gap={4}>
          <IconArrowLeft size={14} /> {t('bulk.back')}
        </Group>
      </Anchor>
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={2}>{t('bulk.title')}</Title>
          <Text size="sm" c="dimmed">
            {view?.label}
            {params.get('category')
              ? ` · ${CATEGORY_LABELS[params.get('category') as keyof typeof CATEGORY_LABELS]}`
              : ''}
            {params.get('q') ? ` · "${params.get('q')}"` : ''} · {t('bulk.summary', { count: rows.length })}
          </Text>
        </div>
        <Group gap="xs">
          <Text size="sm">{t('bulk.weightIn')}</Text>
          <SegmentedControl
            size="xs"
            aria-label={t('bulk.weightUnit')}
            value={unit}
            onChange={(v) => chooseUnit(v as Unit)}
            data={[
              { value: 'oz', label: t('bulk.oz') },
              { value: 'g', label: t('bulk.g') },
            ]}
          />
        </Group>
      </Group>
      <BulkApplyBar
        collectionId={collectionId}
        selected={pickedRows}
        scale={scale}
        carTypes={carTypes.data ?? null}
        condition={condition}
        lengthUnit={length}
        lengthLabel={metric ? t('bulk.lengthM') : t('bulk.lengthFt')}
        onClearSelection={pickNone}
        // The whole collection, not just this table: lists, item pages and reports show these too.
        onApplied={() => queryClient.invalidateQueries({ queryKey: [collectionId] })}
      />
      {list.isLoading ? (
        <Loading />
      ) : (
        <ScrollArea type="auto">
          <Table striped highlightOnHover style={{ minWidth: 1340 }} verticalSpacing={4}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={32}>
                  <Checkbox
                    size="xs"
                    aria-label={t('bulk.apply.selectAll')}
                    checked={allPicked}
                    indeterminate={pickedRows.length > 0 && !allPicked}
                    onChange={() => (allPicked ? pickNone() : setPicked(new Set(rows.map((r) => r.id))))}
                  />
                </Table.Th>
                <Table.Th style={{ minWidth: 220 }}>{t('bulk.item')}</Table.Th>
                <Table.Th w={100}>{t('bulk.weight', { unit: unit === 'oz' ? t('bulk.oz') : t('bulk.g') })}</Table.Th>
                <Table.Th w={90}>
                  {t('bulk.length', { unit: metric ? t('bulk.lengthM') : t('bulk.lengthFt') })}
                </Table.Th>
                <Table.Th w={150}>{t('bulk.carType')}</Table.Th>
                <Table.Th w={160}>{t('bulk.subType')}</Table.Th>
                <Table.Th w={150}>{t('bulk.couplers')}</Table.Th>
                <Table.Th w={130}>{t('bulk.wheels')}</Table.Th>
                <Table.Th w={80}>{t('bulk.wheelIn')}</Table.Th>
                <Table.Th w={110}>{t('bulk.axle')}</Table.Th>
                <Table.Th w={150}>{t('bulk.location')}</Table.Th>
                <Table.Th w={130}>{t('bulk.condition')}</Table.Th>
                <Table.Th w={70}>{t('bulk.forSale')}</Table.Th>
                <Table.Th w={110}>{t('bulk.asking')}</Table.Th>
                <Table.Th w={24} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((r, i) => {
                const eq = r.equipment;
                const isRolling = r.category === 'rolling_stock';
                const carType = (carTypes.data ?? []).find((c) => c.id === eq?.carTypeId);
                const typeId = carType ? ((carType.parentId as string | null) ?? carType.id) : null;
                const subId = carType?.parentId ? carType.id : null;
                const weightShown =
                  eq?.weightG == null
                    ? ''
                    : unit === 'oz'
                      ? Math.round((eq.weightG / GRAMS_PER_OZ) * 100) / 100
                      : eq.weightG;
                const rowName = r.displayName ?? r.productName ?? t('bulk.unnamed');
                const cellLabel = (col: string) =>
                  t('bulk.cellLabel', { column: columnNames[col] ?? col, item: rowName });
                const select = (
                  col: string,
                  data: { value: string; label: string }[],
                  value: string | null,
                  onChange: (v: string | null) => void,
                  disabled = false,
                ) => (
                  <Select
                    size="xs"
                    data={data}
                    value={value}
                    onChange={onChange}
                    searchable
                    clearable
                    disabled={disabled}
                    comboboxProps={{ withinPortal: true }}
                    data-col={col}
                    data-row={String(i)}
                    aria-label={cellLabel(col)}
                  />
                );
                // A list cell that can add a new entry by typing it (decided 2026-11-27).
                const refSelect = (
                  col: string,
                  kind: string,
                  value: string | null,
                  onChange: (v: string | null) => void,
                ) => (
                  <ReferenceSelect
                    collectionId={collectionId}
                    kind={kind}
                    size="xs"
                    value={value}
                    onChange={onChange}
                    comboboxProps={{ withinPortal: true }}
                    data-col={col}
                    data-row={String(i)}
                    aria-label={cellLabel(col)}
                  />
                );
                const refSelectTyped = (
                  col: string,
                  scope: { topLevel?: boolean; parentId?: string | null; disabled?: boolean },
                  value: string | null,
                  onChange: (v: string | null) => void,
                ) => (
                  <ReferenceSelect
                    collectionId={collectionId}
                    kind="car_type"
                    size="xs"
                    {...scope}
                    value={value}
                    onChange={onChange}
                    comboboxProps={{ withinPortal: true }}
                    data-col={col}
                    data-row={String(i)}
                    aria-label={cellLabel(col)}
                  />
                );
                return (
                  <Table.Tr key={r.id} bg={picked.has(r.id) ? 'var(--mantine-primary-color-light)' : undefined}>
                    <Table.Td>
                      <Checkbox
                        size="xs"
                        aria-label={t('bulk.apply.select', { item: rowName })}
                        checked={picked.has(r.id)}
                        onChange={(e) =>
                          pick(i, e.currentTarget.checked, (e.nativeEvent as MouseEvent).shiftKey === true)
                        }
                      />
                    </Table.Td>
                    <Table.Td>
                      <Anchor component={Link} to={`/c/${collectionId}/items/${r.id}`} size="sm" fw={500}>
                        {r.displayName ?? r.productName ?? t('bulk.unnamed')}
                      </Anchor>
                      <Text size="xs" c="dimmed">
                        {[r.roadName, r.roadNumber].filter(Boolean).join(' ') || CATEGORY_LABELS[r.category]}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      {eq && (
                        <NumberCell
                          col="weight"
                          row={i}
                          label={cellLabel('weight')}
                          shown={weightShown === '' ? null : weightShown}
                          decimals={unit === 'oz' ? 2 : 1}
                          onSave={(n) => {
                            const grams =
                              n === null
                                ? null
                                : unit === 'oz'
                                  ? Math.round(n * GRAMS_PER_OZ * 10) / 10
                                  : Math.round(n * 10) / 10;
                            if (grams !== null && !(grams > 0)) return;
                            save(r, { equipment: { weightG: grams } });
                          }}
                        />
                      )}
                    </Table.Td>
                    <Table.Td>
                      {eq && (
                        <NumberCell
                          col="length"
                          row={i}
                          label={cellLabel('length')}
                          shown={eq.lengthScaleFt == null ? null : length.toDisplay(eq.lengthScaleFt)}
                          decimals={length.decimals}
                          onSave={(n) => {
                            if (n !== null && !(n > 0)) return;
                            save(r, { equipment: { lengthScaleFt: n === null ? null : length.fromDisplay(n) } });
                          }}
                        />
                      )}
                    </Table.Td>
                    <Table.Td>
                      {eq &&
                        isRolling &&
                        refSelectTyped('type', { topLevel: true }, typeId, (v) =>
                          save(r, { equipment: { carTypeId: v } }),
                        )}
                    </Table.Td>
                    <Table.Td>
                      {eq &&
                        isRolling &&
                        refSelectTyped('sub', { parentId: typeId, disabled: !typeId }, subId, (v) =>
                          save(r, { equipment: { carTypeId: v ?? typeId } }),
                        )}
                    </Table.Td>
                    <Table.Td>
                      {eq &&
                        refSelect('coupler', 'coupler_type', eq.couplerTypeId, (v) =>
                          save(r, { equipment: { couplerTypeId: v } }),
                        )}
                    </Table.Td>
                    <Table.Td>
                      {eq &&
                        refSelect('wheels', 'wheel_type', eq.wheelTypeId, (v) =>
                          save(r, { equipment: { wheelTypeId: v } }),
                        )}
                    </Table.Td>
                    <Table.Td>
                      {eq && (
                        <NumberCell
                          col="wheeldia"
                          row={i}
                          label={cellLabel('wheeldia')}
                          shown={eq.wheelDiameterIn}
                          decimals={0}
                          onSave={(d) => {
                            const v = d === null ? null : Math.round(d);
                            if (v !== null && (v < 10 || v > 60)) return;
                            save(r, { equipment: { wheelDiameterIn: v } });
                          }}
                        />
                      )}
                    </Table.Td>
                    <Table.Td>
                      {eq &&
                        refSelect('axle', 'axle_length', eq.axleLengthId, (v) =>
                          save(r, { equipment: { axleLengthId: v } }),
                        )}
                    </Table.Td>
                    <Table.Td>
                      {refSelect('location', 'location', r.locationId, (v) => save(r, { locationId: v }))}
                    </Table.Td>
                    <Table.Td>
                      {select(
                        'condition',
                        condition,
                        r.conditionGrade == null ? null : String(conditionPickerValue(r.conditionGrade, scale)),
                        (v) => save(r, { conditionGrade: v == null ? null : Number(v) }),
                      )}
                    </Table.Td>
                    <Table.Td>
                      {/* Only owned, single items can be for sale; counted track uses the Track page (FS1). */}
                      {r.status === 'owned' && r.trackingMode === 'unit' && (
                        <Checkbox
                          checked={r.forSale}
                          onChange={(e) => save(r, { forSale: e.currentTarget.checked })}
                          data-col="forSale"
                          data-row={String(i)}
                          aria-label={cellLabel('forSale')}
                        />
                      )}
                    </Table.Td>
                    <Table.Td>
                      {r.forSale &&
                        (() => {
                          const currency = r.askingCurrency ?? base;
                          const digits = minorDigits(currency);
                          return (
                            <NumberCell
                              col="asking"
                              row={i}
                              label={cellLabel('asking')}
                              shown={r.askingPriceMinor == null ? null : r.askingPriceMinor / 10 ** digits}
                              decimals={digits}
                              onSave={(n) => {
                                if (n !== null && !(n >= 0)) return;
                                save(r, {
                                  askingPrice:
                                    n === null ? null : { amountMinor: Math.round(n * 10 ** digits), currency },
                                });
                              }}
                            />
                          );
                        })()}
                    </Table.Td>
                    <Table.Td>
                      {saved[r.id] && Date.now() - (saved[r.id] ?? 0) < 4000 && (
                        <IconCheck size={16} color="var(--mantine-color-rtgreen-6)" aria-label={t('bulk.saved')} />
                      )}
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      )}
    </Stack>
  );
}

/**
 * A number cell that keeps what you type while other rows save in the background, and saves
 * only when the text differs from what it showed (so 3.25 oz shown for 92 g isn't re-saved as
 * 92.1 g). Arriving selects the old value so typing replaces it; Enter moves down.
 */
function NumberCell({
  col,
  row,
  label,
  shown,
  decimals,
  onSave,
}: {
  col: string;
  row: number;
  /** Read out by screen readers: the column and the item. */
  label: string;
  shown: number | null;
  decimals: number;
  onSave: (value: number | null) => void;
}) {
  const shownText = shown == null ? '' : String(shown);
  const [text, setText] = useState(shownText);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(shownText);
  }, [shownText]);
  return (
    <NumberInput
      size="xs"
      hideControls
      min={0}
      decimalScale={decimals}
      allowDecimal={decimals > 0}
      value={text}
      onChange={(v) => setText(String(v))}
      data-col={col}
      data-row={String(row)}
      aria-label={label}
      onKeyDown={moveDown}
      onFocus={(e) => {
        focused.current = true;
        // After the number input has placed its cursor (it moves it on focus).
        const input = e.currentTarget;
        setTimeout(() => input.select(), 0);
      }}
      onBlur={() => {
        focused.current = false;
        const t = text.trim();
        if (t === shownText) return;
        if (t === '') return onSave(null);
        const n = Number(t);
        if (Number.isFinite(n)) onSave(n);
        else setText(shownText);
      }}
    />
  );
}
