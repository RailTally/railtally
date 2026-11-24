// Small form inputs for RailTally's stored shapes: money (minor units + currency), fuzzy
// dates ({ on, precision }) and condition grades (1–10 shown in the chosen scale).

import { Group, Select, TextInput, type TextInputProps } from '@mantine/core';
import { type ConditionScale, conditionOptions, conditionPickerValue } from '@railtally/shared';
import { useEffect, useState } from 'react';
import { moneyInputValue, parseMoney } from '../lib/money.ts';

export interface Money {
  amountMinor: number;
  currency: string;
}

export interface FuzzyDate {
  on: string;
  precision: 'day' | 'month' | 'quarter' | 'year';
}

/** Amount box in the given currency. Calls onChange with null when emptied. */
export function MoneyInput({
  value,
  currency,
  onChange,
  ...rest
}: Omit<TextInputProps, 'value' | 'onChange'> & {
  value: Money | null | undefined;
  currency: string;
  onChange: (m: Money | null) => void;
}) {
  const [text, setText] = useState(moneyInputValue(value?.amountMinor, value?.currency ?? currency));
  const [error, setError] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resync only when the stored value changes, not while typing
  useEffect(() => {
    if (value?.amountMinor !== parseMoney(text, currency)) setText(moneyInputValue(value?.amountMinor, currency));
  }, [value?.amountMinor]);
  return (
    <TextInput
      inputMode="decimal"
      rightSection={<span style={{ fontSize: 11, opacity: 0.6 }}>{currency}</span>}
      rightSectionWidth={44}
      value={text}
      error={error}
      onChange={(e) => {
        const t = e.currentTarget.value;
        setText(t);
        const minor = parseMoney(t, currency);
        if (minor === undefined) {
          setError('Enter an amount like 32.95');
          return;
        }
        setError(null);
        onChange(minor === null ? null : { amountMinor: minor, currency });
      }}
      {...rest}
    />
  );
}

const PRECISIONS = [
  { value: 'day', label: 'Exact day' },
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
];

const PLACEHOLDER = { day: '2026-03-15', month: '2026-03', year: '2026', quarter: '2026-03' } as const;

/** Converts typed text to a stored fuzzy date (month/year stored as their first day). */
export function toFuzzyDate(text: string, precision: FuzzyDate['precision']): FuzzyDate | null | undefined {
  const t = text.trim();
  if (!t) return null;
  const m =
    precision === 'year'
      ? /^(\d{4})$/.exec(t)
      : precision === 'day'
        ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(t)
        : /^(\d{4})-(\d{2})$/.exec(t);
  if (!m) return undefined;
  const on = precision === 'year' ? `${m[1]}-01-01` : precision === 'day' ? t : `${m[1]}-${m[2]}-01`;
  const d = new Date(`${on}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== on) return undefined;
  return { on, precision };
}

export function fuzzyDateText(v: FuzzyDate | null | undefined): string {
  if (!v) return '';
  if (v.precision === 'year') return v.on.slice(0, 4);
  if (v.precision === 'day') return v.on;
  return v.on.slice(0, 7);
}

export function FuzzyDateInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: FuzzyDate | null | undefined;
  onChange: (v: FuzzyDate | null) => void;
}) {
  const [precision, setPrecision] = useState<FuzzyDate['precision']>(value?.precision ?? 'month');
  const [text, setText] = useState(fuzzyDateText(value));
  const [error, setError] = useState<string | null>(null);
  const apply = (t: string, p: FuzzyDate['precision']) => {
    const parsed = toFuzzyDate(t, p);
    if (parsed === undefined) {
      setError(`Use ${PLACEHOLDER[p]}`);
      return;
    }
    setError(null);
    onChange(parsed);
  };
  return (
    <Group gap={6} align="flex-start" wrap="nowrap">
      <TextInput
        label={label}
        placeholder={PLACEHOLDER[precision]}
        value={text}
        error={error}
        onChange={(e) => {
          setText(e.currentTarget.value);
          apply(e.currentTarget.value, precision);
        }}
        style={{ flex: 1 }}
      />
      <Select
        label="Known to"
        data={PRECISIONS}
        value={precision === 'quarter' ? 'month' : precision}
        allowDeselect={false}
        onChange={(p) => {
          const next = (p ?? 'month') as FuzzyDate['precision'];
          setPrecision(next);
          if (text.trim()) apply(text, next);
        }}
        w={120}
      />
    </Group>
  );
}

export function ConditionSelect({
  label,
  value,
  scale,
  onChange,
}: {
  label: string;
  value: number | null | undefined;
  scale: ConditionScale;
  onChange: (grade: number | null) => void;
}) {
  return (
    <Select
      label={label}
      placeholder="Not graded"
      clearable
      data={conditionOptions(scale).map((o) => ({ value: String(o.value), label: o.label }))}
      value={value == null ? null : String(conditionPickerValue(value, scale))}
      onChange={(v) => onChange(v == null ? null : Number(v))}
    />
  );
}
