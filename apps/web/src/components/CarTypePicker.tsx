// Car type and sub-type (decided 2026-11-27): two dropdowns. "Car type" lists the main
// types (Boxcar, Covered hopper…); "Sub-type" lists only that type's sub-types (50' boxcar,
// Plug door boxcar…) and is optional. The item stores the sub-type when one is picked,
// else the main type. Both can add a new entry by typing it; a new sub-type goes under the
// chosen car type.

import { useTranslation } from 'react-i18next';
import { useReferenceList } from '../lib/queries.ts';
import { ReferenceSelect } from './ReferenceSelect.tsx';

/** Splits a stored car type id into its main type and sub-type. */
export function useCarTypeParts(collectionId: string, value: string | null) {
  const list = useReferenceList(collectionId, 'car_type', { hidden: true });
  const current = (list.data ?? []).find((r) => r.id === value);
  const parentId = (current?.parentId as string | null | undefined) ?? null;
  return {
    typeId: current ? (parentId ?? current.id) : null,
    subId: current && parentId ? current.id : null,
  };
}

export function CarTypePicker({
  collectionId,
  value,
  onChange,
}: {
  collectionId: string;
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const { t } = useTranslation('items');
  const { typeId, subId } = useCarTypeParts(collectionId, value);
  return (
    <>
      <ReferenceSelect
        collectionId={collectionId}
        kind="car_type"
        topLevel
        label={t('carType.label')}
        placeholder={t('carType.placeholder')}
        value={typeId}
        onChange={(v) => onChange(v)}
      />
      <ReferenceSelect
        collectionId={collectionId}
        kind="car_type"
        parentId={typeId}
        label={t('carType.sub')}
        placeholder={typeId ? t('carType.optional') : t('carType.pickFirst')}
        disabled={!typeId}
        value={subId}
        onChange={(v) => onChange(v ?? typeId)}
      />
    </>
  );
}
