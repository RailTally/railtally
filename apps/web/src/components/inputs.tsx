// Small form inputs for RailTally's stored shapes: money (minor units + currency), fuzzy
// dates ({ on, precision }) and condition grades (1–10 shown in the chosen scale).

import { Group, Select, TextInput, type TextInputProps } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { type ConditionScale, conditionPickerValue } from '@railtally/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { conditionOptions } from '../lib/condition.ts';
import { browserDateOrder, type DateOrder, dayText, monthText, parseDay, parseMonth } from '../lib/dates.ts';
import { moneyInputValue, parseMoney } from '../lib/money.ts';
import { useSettings } from '../lib/queries.ts';

export interface Money {
  amountMinor: number;
  currency: string;
}

export interface FuzzyDate {
  on: string;
  precision: 'day' | 'month' | 'quarter' | 'year';
}

/**
 * Lets a form know when an amount or date box holds text that isn't valid. Such a box keeps
 * the last valid value in the form (it can't send "abc"), so without this, Save would quietly
 * use the old value (Codex review 2026-12-08, W4). Wrap the form in
 * `<InputGuard value={guard}>` and start Save with `if (guard.blocked()) return;`.
 */
type Report = (box: symbol, bad: boolean) => void;
const InvalidInputs = createContext<Report | null>(null);
export const InputGuard = InvalidInputs.Provider;

export function useInputGuard(): Report & {
  blocked: () => boolean;
  holdsInvalid: () => boolean;
  /** Same as holdsInvalid(), as state, so a form re-renders when it changes (unsaved check). */
  invalid: boolean;
} {
  const { t } = useTranslation();
  const bad = useRef(new Set<symbol>());
  const [invalid, setInvalid] = useState(false);
  const report = useCallback<Report>((box, isBad) => {
    if (isBad) bad.current.add(box);
    else bad.current.delete(box);
    setInvalid(bad.current.size > 0);
  }, []);
  return useMemo(
    () =>
      Object.assign(report, {
        invalid,
        /** Whether any box holds text that isn't a valid value yet (no message). */
        holdsInvalid: () => bad.current.size > 0,
        blocked: () => {
          if (bad.current.size === 0) return false;
          notifications.show({ color: 'red', message: t('input.fixMarked') });
          return true;
        },
      }),
    [report, t, invalid],
  );
}

/** Tells the surrounding InputGuard (if any) whether this box holds invalid text. */
function useReportInvalid(): (bad: boolean) => void {
  const report = useContext(InvalidInputs);
  const box = useRef(Symbol('input'));
  useEffect(() => () => report?.(box.current, false), [report]);
  return useCallback((bad: boolean) => report?.(box.current, bad), [report]);
}

/** Amount box in the given currency. Calls onChange with null when emptied. */
export function MoneyInput({
  value,
  currency,
  onChange,
  error: outsideError,
  ...rest
}: Omit<TextInputProps, 'value' | 'onChange'> & {
  value: Money | null | undefined;
  currency: string;
  onChange: (m: Money | null) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(moneyInputValue(value?.amountMinor, value?.currency ?? currency));
  const [error, setError] = useState<string | null>(null);
  const reportInvalid = useReportInvalid();
  // A box hidden while it holds invalid text (a mode switch) clears its amount, so it comes back
  // empty rather than with an older amount nobody chose to keep (Codex review of 336f435).
  const latest = useRef({ error, onChange });
  latest.current = { error, onChange };
  useEffect(
    () => () => {
      if (latest.current.error) latest.current.onChange(null);
    },
    [],
  );
  // Resync when the stored value or the currency changes, not while typing. A new currency
  // reformats the same minor units (12.34 USD → 1234 JPY), so the box shows what will be saved
  // (Codex review 2026-12-08, W5). Invalid text stays until it's corrected: a total that follows
  // the lines mustn't replace "abc" behind the person's back and let Save through.
  // biome-ignore lint/correctness/useExhaustiveDependencies: text and error are read, not followed
  useEffect(() => {
    if (error) return;
    if (value?.amountMinor !== parseMoney(text, currency)) setText(moneyInputValue(value?.amountMinor, currency));
  }, [value?.amountMinor, currency]);
  return (
    <TextInput
      inputMode="decimal"
      // The currency is the only cue for which money a box means: readable size and grey (WD-22).
      rightSection={
        <span style={{ fontSize: 'var(--mantine-font-size-xs)', color: 'var(--mantine-color-dimmed)' }}>
          {currency}
        </span>
      }
      rightSectionWidth={44}
      value={text}
      error={error ?? outsideError}
      onChange={(e) => {
        const typed = e.currentTarget.value;
        setText(typed);
        const minor = parseMoney(typed, currency);
        if (minor === undefined) {
          setError(t('input.amountHint'));
          reportInvalid(true);
          return;
        }
        setError(null);
        reportInvalid(false);
        onChange(minor === null ? null : { amountMinor: minor, currency });
      }}
      {...rest}
    />
  );
}

const PRECISIONS = [
  { value: 'day', label: 'input.exactDay' },
  { value: 'month', label: 'input.month' },
  { value: 'quarter', label: 'input.quarter' },
  { value: 'year', label: 'input.year' },
] as const;

/** The date order typed dates use: the collection's setting, or this browser's when it's "auto". */
export function useDateOrder(): DateOrder {
  const { collectionId = '' } = useParams();
  const setting = useSettings(collectionId).data?.settings['import.date_order'] ?? 'auto';
  return setting === 'auto' ? browserDateOrder() : setting;
}

/** The example shown in an empty date box, written in the user's date order. */
function placeholder(precision: FuzzyDate['precision'], order: DateOrder): string {
  if (precision === 'day') return dayText('2026-03-15', order);
  if (precision === 'month') return monthText('2026-03');
  return precision === 'year' ? '2026' : 'Q2 2026';
}

/**
 * Converts typed text to a stored fuzzy date (month, quarter and year stored as their first day).
 * Days and months are read in the given date order (year-first always works). A quarter is typed
 * "Q2 2026" or "2026 Q2"; a month typed while Quarter is picked means its quarter.
 */
export function toFuzzyDate(
  text: string,
  precision: FuzzyDate['precision'],
  order: DateOrder = 'mdy',
): FuzzyDate | null | undefined {
  const t = text.trim();
  if (!t) return null;
  if (precision === 'quarter') {
    const qFirst = /^[Qq]([1-4])\s*[-/ ]?\s*(\d{4})$/.exec(t);
    const yearFirst = /^(\d{4})\s*[-/ ]?\s*[Qq]([1-4])$/.exec(t);
    const ym = parseMonth(t);
    let year: string | undefined;
    let quarter: number | undefined;
    if (qFirst) {
      quarter = Number(qFirst[1]);
      year = qFirst[2];
    } else if (yearFirst) {
      year = yearFirst[1];
      quarter = Number(yearFirst[2]);
    } else if (ym) {
      year = ym.slice(0, 4);
      quarter = Math.floor((Number(ym.slice(5, 7)) - 1) / 3) + 1;
    }
    if (!year || !quarter) return undefined;
    return { on: `${year}-${String((quarter - 1) * 3 + 1).padStart(2, '0')}-01`, precision };
  }
  if (precision === 'year') return /^\d{4}$/.test(t) ? { on: `${t}-01-01`, precision } : undefined;
  if (precision === 'day') {
    const on = parseDay(t, order);
    return on ? { on, precision } : undefined;
  }
  const ym = parseMonth(t);
  return ym ? { on: `${ym}-01`, precision } : undefined;
}

/** A stored fuzzy date as it's typed, in the given date order. */
export function fuzzyDateText(v: FuzzyDate | null | undefined, order: DateOrder = 'mdy'): string {
  if (!v) return '';
  if (v.precision === 'year') return v.on.slice(0, 4);
  if (v.precision === 'day') return dayText(v.on, order);
  if (v.precision === 'quarter') return `Q${Math.floor((Number(v.on.slice(5, 7)) - 1) / 3) + 1} ${v.on.slice(0, 4)}`;
  return monthText(v.on);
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
  const { t } = useTranslation();
  const order = useDateOrder();
  const [precision, setPrecision] = useState<FuzzyDate['precision']>(value?.precision ?? 'month');
  // Until the person types, the box shows the stored value in their date order (which can
  // arrive a moment later, with the collection's settings).
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? fuzzyDateText(value, order);
  const [error, setError] = useState<string | null>(null);
  const reportInvalid = useReportInvalid();
  const apply = (input: string, p: FuzzyDate['precision']) => {
    const parsed = toFuzzyDate(input, p, order);
    if (parsed === undefined) {
      setError(t('input.useFormat', { format: placeholder(p, order) }));
      reportInvalid(true);
      return;
    }
    setError(null);
    reportInvalid(false);
    onChange(parsed);
  };
  return (
    <Group gap={6} align="flex-start" wrap="nowrap">
      <TextInput
        label={label}
        placeholder={placeholder(precision, order)}
        value={text}
        error={error}
        onChange={(e) => {
          setTyped(e.currentTarget.value);
          apply(e.currentTarget.value, precision);
        }}
        style={{ flex: 1 }}
      />
      <Select
        label={t('input.knownTo')}
        data={PRECISIONS.map((p) => ({ value: p.value, label: t(p.label) }))}
        value={precision}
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

/**
 * An exact-day box (YYYY-MM-DD stored), shown and typed in the user's date order. `value` is
 * what the parent holds: a valid YYYY-MM-DD, or the raw text while it isn't one yet, so a
 * parent's own `^\d{4}-\d{2}-\d{2}$` check still refuses to save a half-typed date.
 */
export function DayInput({
  value,
  onChange,
  ...rest
}: Omit<TextInputProps, 'value' | 'onChange' | 'placeholder'> & { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  const order = useDateOrder();
  const example = dayText('2026-03-15', order);
  // What was typed, and what that sent up; if the parent's value has since changed (a reset),
  // show the parent's value instead.
  const [typed, setTyped] = useState<{ text: string; sent: string } | null>(null);
  const mine = typed && typed.sent === value ? typed.text : null;
  // What's shown is checked, whether typed here or held by the parent: a box shown again (a
  // mode switch) gets the parent's raw text back and must still be marked (Codex review of 336f435).
  const bad =
    mine !== null
      ? mine.trim() !== '' && !parseDay(mine, order)
      : value.trim() !== '' && parseDay(value, order) !== value; // a real day (not 02-30) in YYYY-MM-DD
  // The parent's own date check may not cover every form; the guard does.
  const reportInvalid = useReportInvalid();
  useEffect(() => reportInvalid(bad), [bad, reportInvalid]);
  return (
    <TextInput
      {...rest}
      placeholder={example}
      value={mine ?? dayText(value, order)}
      error={rest.error ?? (bad ? t('input.useFormat', { format: example }) : null)}
      onChange={(e) => {
        const input = e.currentTarget.value;
        const sent = parseDay(input, order) ?? input;
        setTyped({ text: input, sent });
        onChange(sent);
      }}
    />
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
  const { t } = useTranslation();
  return (
    <Select
      label={label}
      placeholder={t('input.notGraded')}
      clearable
      data={conditionOptions(scale).map((o) => ({ value: String(o.value), label: o.label }))}
      value={value == null ? null : String(conditionPickerValue(value, scale))}
      onChange={(v) => onChange(v == null ? null : Number(v))}
    />
  );
}
