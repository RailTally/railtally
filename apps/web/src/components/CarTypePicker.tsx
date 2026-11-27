// Car type and sub-type (decided 2026-11-27): two dropdowns. "Car type" lists the main
// types (Boxcar, Covered hopper…); "Sub-type" lists only that type's sub-types (50' boxcar,
// Plug door boxcar…) and is optional. The item stores the sub-type when one is picked,
// else the main type. Sub-types are added under Lists > Car types.

import { Select } from '@mantine/core';
import { useReferenceList } from '../lib/queries.ts';

export function CarTypePicker({
  collectionId,
  value,
  onChange,
}: {
  collectionId: string;
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const list = useReferenceList(collectionId, 'car_type', { hidden: true });
  const rows = list.data ?? [];
  const current = rows.find((r) => r.id === value);
  const parentId = (current?.parentId as string | null | undefined) ?? null;
  const typeId = current ? (parentId ?? current.id) : null;
  const subId = current && parentId ? current.id : null;
  // Hidden entries stay visible only when they're the current choice.
  const shown = (r: (typeof rows)[number]) => !r.hidden || r.id === typeId || r.id === subId;
  const types = rows.filter((r) => !r.parentId && shown(r));
  const subs = rows.filter((r) => typeId && r.parentId === typeId && shown(r));

  return (
    <>
      <Select
        label="Car type"
        placeholder="Pick a type"
        searchable
        clearable
        data={types.map((r) => ({ value: r.id, label: r.name }))}
        value={typeId}
        onChange={(v) => onChange(v)}
        nothingFoundMessage="Add car types under Lists"
      />
      <Select
        label="Sub-type"
        placeholder={!typeId ? 'Pick a car type first' : subs.length ? 'Optional' : 'None for this type'}
        searchable
        clearable
        disabled={!typeId || subs.length === 0}
        data={subs.map((r) => ({ value: r.id, label: r.name }))}
        value={subId}
        onChange={(v) => onChange(v ?? typeId)}
      />
    </>
  );
}
