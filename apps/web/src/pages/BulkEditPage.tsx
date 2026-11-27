// Bulk edit (decided 2026-11-27): the Items list (same tab and filters) as an editable table
// for working down a shelf: weight, length, car type and sub-type, couplers, wheels, axle
// length, location and condition. Each cell saves when you leave it (Enter moves down to
// the same column on the next item, for "car on the scale, type, next"). Weight is in ounces
// or grams, following the collection's Units setting, with a switch.

import {
  Anchor,
  Group,
  Loader,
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
import { type ConditionScale, conditionOptions, conditionPickerValue } from '@railtally/shared';
import { IconArrowLeft, IconCheck } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { ApiError, api, inCollection } from '../lib/api.ts';
import { CATEGORY_LABELS, STATUS_VIEWS } from '../lib/labels.ts';
import { type ItemSummary, type RefRow, useReferenceList, useSettings } from '../lib/queries.ts';

interface BulkRow extends ItemSummary {
  version: number;
  locationId: string | null;
  equipment: {
    weightG: number | null;
    lengthScaleFt: number | null;
    carTypeId: string | null;
    couplerTypeId: string | null;
    wheelTypeId: string | null;
    wheelDiameterIn: number | null;
    axleLengthId: string | null;
  } | null;
}

type Unit = 'oz' | 'g';
const GRAMS_PER_OZ = 28.349523125;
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
  const { collectionId = '' } = useParams();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const settings = useSettings(collectionId);
  const view = STATUS_VIEWS.find((v) => v.value === params.get('view')) ?? STATUS_VIEWS[0];
  const query = new URLSearchParams({ view: 'bulk', limit: '1000' });
  if (view?.statuses.length) query.set('status', view.statuses.join(','));
  for (const [k, p] of [
    ['category', 'category'],
    ['locationId', 'location'],
    ['tagId', 'tag'],
    ['q', 'q'],
  ] as const) {
    const v = params.get(p);
    if (v) query.set(k, v);
  }
  const key = [collectionId, 'items', 'bulk', query.toString()];
  const list = useQuery({
    queryKey: key,
    queryFn: async () => (await api<{ items: BulkRow[] }>(inCollection(collectionId, `/items?${query}`))).items,
  });

  const metric = settings.data?.collection.units === 'metric';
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
  const couplers = useReferenceList(collectionId, 'coupler_type');
  const wheels = useReferenceList(collectionId, 'wheel_type');
  const axles = useReferenceList(collectionId, 'axle_length');
  const locations = useReferenceList(collectionId, 'location');
  const scale = (settings.data?.settings['display.condition_scale'] ?? 'grade10') as ConditionScale;
  const [saved, setSaved] = useState<Record<string, number>>({});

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
                equipment: body.equipment
                  ? ({ ...(r.equipment as object), ...(body.equipment as object) } as BulkRow['equipment'])
                  : r.equipment,
              }
            : r,
        ),
      );
      setSaved((s) => ({ ...s, [row.id]: Date.now() }));
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof ApiError ? err.message : 'Could not save that change.',
      });
      await queryClient.invalidateQueries({ queryKey: key });
    }
  };

  const rows = list.data ?? [];
  const backTo = `/c/${collectionId}/items?${params}`;
  const options = (l: RefRow[] | undefined) => (l ?? []).map((r) => ({ value: r.id, label: r.name }));
  const mainTypes = useMemo(
    () => (carTypes.data ?? []).filter((r) => !r.parentId && !r.hidden).map((r) => ({ value: r.id, label: r.name })),
    [carTypes.data],
  );
  const condition = conditionOptions(scale).map((o) => ({ value: String(o.value), label: o.label }));

  if (list.isError) return <Text c="red">{list.error.message}</Text>;
  return (
    <Stack gap="sm" pb="xl">
      <Anchor component={Link} to={backTo} size="sm">
        <Group gap={4}>
          <IconArrowLeft size={14} /> Back to the list
        </Group>
      </Anchor>
      <Group justify="space-between" align="flex-end">
        <div>
          <Title order={2}>Bulk edit</Title>
          <Text size="sm" c="dimmed">
            {view?.label}
            {params.get('category')
              ? ` · ${CATEGORY_LABELS[params.get('category') as keyof typeof CATEGORY_LABELS]}`
              : ''}
            {params.get('q') ? ` · "${params.get('q')}"` : ''} · {rows.length} items. Each cell saves when you leave it;
            Enter moves down to the next item.
          </Text>
        </div>
        <Group gap="xs">
          <Text size="sm">Weight in</Text>
          <SegmentedControl
            size="xs"
            value={unit}
            onChange={(v) => chooseUnit(v as Unit)}
            data={[
              { value: 'oz', label: 'oz' },
              { value: 'g', label: 'g' },
            ]}
          />
        </Group>
      </Group>
      {list.isLoading ? (
        <Loader />
      ) : (
        <ScrollArea type="auto">
          <Table striped highlightOnHover style={{ minWidth: 1300 }} verticalSpacing={4}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th style={{ minWidth: 220 }}>Item</Table.Th>
                <Table.Th w={100}>Weight ({unit})</Table.Th>
                <Table.Th w={90}>Length (ft)</Table.Th>
                <Table.Th w={150}>Car type</Table.Th>
                <Table.Th w={160}>Sub-type</Table.Th>
                <Table.Th w={150}>Couplers</Table.Th>
                <Table.Th w={130}>Wheels</Table.Th>
                <Table.Th w={80}>Wheel (in)</Table.Th>
                <Table.Th w={110}>Axle</Table.Th>
                <Table.Th w={150}>Location</Table.Th>
                <Table.Th w={130}>Condition</Table.Th>
                <Table.Th w={24} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((r, i) => {
                const eq = r.equipment;
                const isRolling = r.category === 'rolling_stock';
                const carType = (carTypes.data ?? []).find((c) => c.id === eq?.carTypeId);
                const typeId = carType ? ((carType.parentId as string | null) ?? carType.id) : null;
                const subs = (carTypes.data ?? [])
                  .filter((c) => typeId && c.parentId === typeId && !c.hidden)
                  .map((c) => ({ value: c.id, label: c.name }));
                const subId = carType?.parentId ? carType.id : null;
                const weightShown =
                  eq?.weightG == null
                    ? ''
                    : unit === 'oz'
                      ? Math.round((eq.weightG / GRAMS_PER_OZ) * 100) / 100
                      : eq.weightG;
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
                  />
                );
                return (
                  <Table.Tr key={r.id}>
                    <Table.Td>
                      <Anchor component={Link} to={`/c/${collectionId}/items/${r.id}`} size="sm" fw={500}>
                        {r.displayName ?? r.productName ?? 'Unnamed item'}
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
                          shown={eq.lengthScaleFt}
                          decimals={1}
                          onSave={(ft) => {
                            if (ft !== null && !(ft > 0)) return;
                            save(r, { equipment: { lengthScaleFt: ft } });
                          }}
                        />
                      )}
                    </Table.Td>
                    <Table.Td>
                      {eq &&
                        isRolling &&
                        select('type', mainTypes, typeId, (v) => save(r, { equipment: { carTypeId: v } }))}
                    </Table.Td>
                    <Table.Td>
                      {eq &&
                        isRolling &&
                        select(
                          'sub',
                          subs,
                          subId,
                          (v) => save(r, { equipment: { carTypeId: v ?? typeId } }),
                          subs.length === 0,
                        )}
                    </Table.Td>
                    <Table.Td>
                      {eq &&
                        select('coupler', options(couplers.data), eq.couplerTypeId, (v) =>
                          save(r, { equipment: { couplerTypeId: v } }),
                        )}
                    </Table.Td>
                    <Table.Td>
                      {eq &&
                        select('wheels', options(wheels.data), eq.wheelTypeId, (v) =>
                          save(r, { equipment: { wheelTypeId: v } }),
                        )}
                    </Table.Td>
                    <Table.Td>
                      {eq && (
                        <NumberCell
                          col="wheeldia"
                          row={i}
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
                        select('axle', options(axles.data), eq.axleLengthId, (v) =>
                          save(r, { equipment: { axleLengthId: v } }),
                        )}
                    </Table.Td>
                    <Table.Td>
                      {select('location', options(locations.data), r.locationId, (v) => save(r, { locationId: v }))}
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
                      {saved[r.id] && Date.now() - (saved[r.id] ?? 0) < 4000 && (
                        <IconCheck size={16} color="var(--mantine-color-rtgreen-6)" aria-label="Saved" />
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
  shown,
  decimals,
  onSave,
}: {
  col: string;
  row: number;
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
